-- Fit each map's traced terrain to the catalogue and write battlefield_map_placements (one-off, run in the database).
-- Areas: a terrain_area footprint with a template_transform is placed directly (the transform maps board to template
-- coordinates; its inverse gives position, turn and mirror). Pieces: each traced dense/light outline is compared with
-- every catalogue piece of the same type and similar size, at the turns that line up their principal axes (plus small
-- corrections); the best fit is kept when its error (mean distance from each vertex to the nearest vertex of the
-- other outline, both ways) is at most :max_error inches. The last statement lists the outlines that fit nothing.
-- Areas were later snapped so near-touching areas touch exactly (pieces moved with them); re-running this script
-- overwrites those placements. Set the map filter in fit_maps (a LIKE pattern; '%' for all). Temp tables last for the session.

create temp table fit_maps as select id from battlefield_maps where id like '%';

-- Areas
insert into battlefield_map_placements (map_id, placement_id, catalogue_id, x, y, angle, mirrored, group_id, source_feature_id, fit_error)
select f.map_id, f.feature_id, 'area-' || f.terrain_template_id,
  (t->>4)::float8, (t->>5)::float8,
  degrees(atan2(-(t->>1)::float8, (t->>3)::float8)),
  ((t->>0)::float8 * (t->>3)::float8 - (t->>1)::float8 * (t->>2)::float8) < 0,
  f.geometry->>'logical_group_id', f.feature_id, 0
from battlefield_map_features f cross join lateral (select f.geometry->'template_transform' t) x
where f.map_id in (select id from fit_maps) and f.feature_type = 'terrain_area'
  and (f.geometry->>'physical_component')::boolean and jsonb_array_length(f.geometry->'template_transform') = 6
  and exists (select 1 from terrain_catalogue c where c.id = 'area-' || f.terrain_template_id)
on conflict (map_id, placement_id) do update set catalogue_id = excluded.catalogue_id, x = excluded.x, y = excluded.y,
  angle = excluded.angle, mirrored = excluded.mirrored, group_id = excluded.group_id, fit_error = 0;

-- Vertices of the traced pieces and of the catalogue pieces (rings closed on the fly)
create temp table fit_tv as
select f.map_id, f.feature_id id, f.feature_type ft, v.ord i, (v.p->>0)::float8 x, (v.p->>1)::float8 y
from battlefield_map_features f, jsonb_array_elements(f.geometry->'coordinates'->0) with ordinality v(p, ord)
where f.map_id in (select id from fit_maps) and f.feature_type in ('dense', 'light') and f.geometry->>'type' = 'Polygon'
  and not (v.ord > 1 and v.ord = jsonb_array_length(f.geometry->'coordinates'->0) and v.p = f.geometry->'coordinates'->0->0);

create temp table fit_cv as
select '' map_id, c.id, c.feature_type ft, v.ord i, (v.p->>0)::float8 x, (v.p->>1)::float8 y
from terrain_catalogue c, jsonb_array_elements(c.outline) with ordinality v(p, ord) where c.kind = 'piece';

-- Area, centroid and principal axis of each outline (polygon moments)
create temp table fit_shape as
with v as (select 't' src, * from fit_tv union all select 'c', * from fit_cv),
e as (select src, map_id, id, ft, x, y,
  coalesce(lead(x) over w, first_value(x) over w) x2, coalesce(lead(y) over w, first_value(y) over w) y2
  from v window w as (partition by src, map_id, id order by i rows between unbounded preceding and unbounded following)),
s as (select src, map_id, id, ft, sum(x * y2 - x2 * y) / 2 a,
  sum((x + x2) * (x * y2 - x2 * y)) / 6 sx, sum((y + y2) * (x * y2 - x2 * y)) / 6 sy,
  sum((x * x + x * x2 + x2 * x2) * (x * y2 - x2 * y)) / 12 sxx, sum((y * y + y * y2 + y2 * y2) * (x * y2 - x2 * y)) / 12 syy,
  sum((x * y2 + 2 * x * y + 2 * x2 * y2 + x2 * y) * (x * y2 - x2 * y)) / 24 sxy
  from e group by 1, 2, 3, 4)
select src, map_id, id, ft, abs(a) area, sx / a cx, sy / a cy,
  0.5 * atan2(2 * (sxy / a - sx * sy / a / a), (sxx / a - (sx / a) ^ 2) - (syy / a - (sy / a) ^ 2)) theta
from s where abs(a) > 1e-6;

-- Candidate fits: catalogue piece c placed at the traced centroid, turned so the principal axes agree (+k*90, +d)
create temp table fit_try as
select t.map_id, t.id tid, c.id cid, t.cx, t.cy,
  (t.theta - c.theta) + radians(k * 90 + d) ang, c.cx ccx, c.cy ccy
from fit_shape t join fit_shape c on c.src = 'c' and c.ft = t.ft and c.area between t.area * 0.75 and t.area * 1.33
cross join generate_series(0, 3) k cross join (values (-4), (-2), (0), (2), (4)) dd(d)
where t.src = 't';

create temp table fit_placed as
select f.map_id, f.tid, f.cid, f.ang, f.cx + (v.x - f.ccx) * cos(f.ang) - (v.y - f.ccy) * sin(f.ang) px,
  f.cy + (v.x - f.ccx) * sin(f.ang) + (v.y - f.ccy) * cos(f.ang) py
from fit_try f join fit_cv v on v.id = f.cid;
create index on fit_placed (map_id, tid, cid, ang);
create index on fit_tv (map_id, id);
analyze fit_placed; analyze fit_tv;

create temp table fit_err as
with there as (select p.map_id, p.tid, p.cid, p.ang, avg(n.d) d from fit_placed p cross join lateral (
  select min(sqrt((t.x - p.px) ^ 2 + (t.y - p.py) ^ 2)) d from fit_tv t where t.map_id = p.map_id and t.id = p.tid) n
  group by 1, 2, 3, 4),
back as (select f.map_id, f.tid, f.cid, f.ang, avg(n.d) d from fit_try f join fit_tv t on t.map_id = f.map_id and t.id = f.tid
  cross join lateral (select min(sqrt((t.x - q.px) ^ 2 + (t.y - q.py) ^ 2)) d from fit_placed q
    where q.map_id = f.map_id and q.tid = f.tid and q.cid = f.cid and q.ang = f.ang) n
  group by 1, 2, 3, 4)
select h.map_id, h.tid, h.cid, h.ang, (h.d + b.d) / 2 err
from there h join back b using (map_id, tid, cid, ang);

create temp table fit_best as
select distinct on (e.map_id, e.tid) e.map_id, e.tid, e.cid, e.ang, e.err, f.cx, f.cy, f.ccx, f.ccy
from fit_err e join fit_try f on f.map_id = e.map_id and f.tid = e.tid and f.cid = e.cid and f.ang = e.ang
order by e.map_id, e.tid, e.err;

-- Placement origin = where the catalogue's local origin lands: traced centroid minus the turned catalogue centroid
insert into battlefield_map_placements (map_id, placement_id, catalogue_id, x, y, angle, mirrored, group_id, source_feature_id, fit_error)
select map_id, tid, cid, cx - (ccx * cos(ang) - ccy * sin(ang)), cy - (ccx * sin(ang) + ccy * cos(ang)),
  mod(degrees(ang)::numeric + 720, 360)::float8, false, null, tid, round(err::numeric, 3)::float8
from fit_best where err <= 0.5
on conflict (map_id, placement_id) do update set catalogue_id = excluded.catalogue_id, x = excluded.x, y = excluded.y,
  angle = excluded.angle, mirrored = false, fit_error = excluded.fit_error;

-- Misfits: traced outlines left as traced (no piece of the same type and size, or the best error over 0.5)
select t.map_id, t.id feature_id, t.ft, round(t.area::numeric, 2) area, b.cid best, round(b.err::numeric, 3) err
from fit_shape t left join fit_best b on b.map_id = t.map_id and b.tid = t.id
where t.src = 't' and (b.err is null or b.err > 0.5) order by 1, 2;

-- Area fit check: mean distance from each placed template vertex to the nearest traced vertex, stored as fit_error.
-- The engine ignores any placement whose fit_error is over 0.5.
with p as (select p.*, c.outline from battlefield_map_placements p join terrain_catalogue c on c.id = p.catalogue_id
  where c.kind = 'area' and p.map_id in (select id from fit_maps)),
v as (select p.map_id, p.placement_id,
  p.x + (case when p.mirrored then -1 else 1 end) * (q->>0)::float8 * cos(radians(p.angle)) - (q->>1)::float8 * sin(radians(p.angle)) px,
  p.y + (case when p.mirrored then -1 else 1 end) * (q->>0)::float8 * sin(radians(p.angle)) + (q->>1)::float8 * cos(radians(p.angle)) py
  from p, jsonb_array_elements(p.outline) q),
t as (select f.map_id, f.feature_id, (e->>0)::float8 x, (e->>1)::float8 y
  from battlefield_map_features f, jsonb_array_elements(f.geometry->'coordinates'->0) e
  where f.feature_type = 'terrain_area' and (f.geometry->>'physical_component')::boolean),
d as (select v.map_id, v.placement_id, avg((select min(sqrt((t.x - v.px) ^ 2 + (t.y - v.py) ^ 2)) from t
  where t.map_id = v.map_id and t.feature_id = v.placement_id)) e from v group by 1, 2)
update battlefield_map_placements b set fit_error = round(d.e::numeric, 3)::float8
from d where b.map_id = d.map_id and b.placement_id = d.placement_id;

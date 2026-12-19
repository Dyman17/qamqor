"""Build + check the Qamqor collar enclosure v1 (OpenSCAD 2021.01, Python 3 + numpy).

  python check_v1.py            # build STL for both variants, run all checks
  OPENSCAD=<path to openscad.com> python check_v1.py

What it does (results are also written to check/results.txt):
  1. renders base / lid / plate STL for cow and sheep into stl/
  2. every mesh must be closed (each edge shared by exactly 2 faces)
  3. volume, bounding box, plate fits Bambu A1 (256 x 256)
  4. slicer-like mass estimate (voxel model: 6 perimeters 2.5 mm, 5 top/bottom
     layers, 15 % infill inside) - same method is applied to the v0.6 STL
  5. interference: all component volumes vs base, vs lid, base vs lid,
     component vs component (45 pairs), and a positive control
  6. cord length from the groove volume
  7. overhang report (down-facing faces steeper than 45 deg from vertical)
Only the standard library and numpy are used.
"""
import itertools, json, os, struct, subprocess, sys, tempfile
from collections import Counter
from pathlib import Path
import numpy as np

HERE = Path(__file__).resolve().parent
SCAD = HERE / "qamqor_collar_v1.scad"
STL = HERE / "stl"
OLD = HERE.parent / "enclosure" / "stl"
RHO = 1.27                # PETG g/cm3
RHO_TPU = 1.21            # TPU 95A g/cm3
TPU_PRICE = 15000 / 1000  # tenge per gram, plan section 3.1 ~15 000 tenge/kg [not verified in KZ]
PRICE = 11999 / 1000      # tenge per gram
OSC = os.environ.get("OPENSCAD") or "openscad"
NCOMP = 10
COMP_NAMES = ["cell", "board+patch", "charger", "amp", "speaker", "motor", "silica", "antenna", "vent nut zone", "screws"]


def scad(variant, part, out, **defs):
    cmd = [OSC, "-D", f'variant="{variant}"', "-D", f'part="{part}"']
    for k, v in defs.items():
        cmd += ["-D", f"{k}={v}"]
    cmd += ["-o", str(out), str(SCAD)]
    if Path(out).exists():
        Path(out).unlink()
    r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    return r.stdout + r.stderr


def load(path):
    data = Path(path).read_bytes()
    if data[:5] == b"solid":                       # ascii (OpenSCAD 2021.01)
        v = [list(map(float, ln.split()[1:4])) for ln in data.decode().splitlines() if ln.strip().startswith("vertex")]
        return np.array(v).reshape(-1, 3, 3) if v else np.zeros((0, 3, 3))
    n = struct.unpack("<I", data[80:84])[0]
    arr = np.frombuffer(data[84:84 + n * 50], dtype=np.dtype([("n", "<3f4"), ("v", "<9f4"), ("a", "<u2")]))
    return arr["v"].reshape(-1, 3, 3).astype(float)


def volume(t):
    return float(np.einsum("ij,ij->i", t[:, 0], np.cross(t[:, 1], t[:, 2])).sum() / 6.0) if len(t) else 0.0


def open_edges(t):
    e = Counter()
    for tri in np.round(t, 4):
        p = [tuple(x) for x in tri]
        for a, b in ((0, 1), (1, 2), (2, 0)):
            e[tuple(sorted((p[a], p[b])))] += 1
    return sum(1 for c in e.values() if c != 2)


def bbox(t):
    pts = t.reshape(-1, 3)
    return pts.min(0), pts.max(0)


# ------------------------------------------------------------------ voxel mass
def voxel_solid(t, dxy=0.5, dz=0.2):
    lo, hi = bbox(t)
    nx, ny, nz = [int(np.ceil((hi[i] - lo[i]) / d)) + 1 for i, d in enumerate((dxy, dxy, dz))]
    ox, oy = lo[0] - 0.0137, lo[1] - 0.0071        # irrational shift avoids edge hits
    cols, zs = [], []
    for tri in t:
        (x0, y0, z0), (x1, y1, z1), (x2, y2, z2) = tri
        det = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
        if abs(det) < 1e-9:
            continue
        ix0 = max(int(np.floor((min(x0, x1, x2) - ox) / dxy)), 0)
        ix1 = min(int(np.ceil((max(x0, x1, x2) - ox) / dxy)), nx - 1)
        iy0 = max(int(np.floor((min(y0, y1, y2) - oy) / dxy)), 0)
        iy1 = min(int(np.ceil((max(y0, y1, y2) - oy) / dxy)), ny - 1)
        gx, gy = np.meshgrid(np.arange(ix0, ix1 + 1), np.arange(iy0, iy1 + 1), indexing="ij")
        px, py = ox + gx * dxy, oy + gy * dxy
        a = ((y1 - y2) * (px - x2) + (x2 - x1) * (py - y2)) / det
        b = ((y2 - y0) * (px - x2) + (x0 - x2) * (py - y2)) / det
        c = 1 - a - b
        m = (a >= 0) & (b >= 0) & (c >= 0)
        if m.any():
            cols.append((gx[m] * ny + gy[m]))
            zs.append(a[m] * z0 + b[m] * z1 + c[m] * z2)
    cols, zs = np.concatenate(cols), np.concatenate(zs)
    order = np.lexsort((zs, cols))
    cols, zs = cols[order], zs[order]
    first = np.r_[0, np.flatnonzero(np.diff(cols)) + 1]
    pos = np.arange(len(cols)) - np.repeat(first, np.diff(np.r_[first, len(cols)]))
    ins, outs = pos % 2 == 0, pos % 2 == 1
    n = min(ins.sum(), outs.sum())
    zin, zout, cin = zs[ins][:n], zs[outs][:n], cols[ins][:n]
    k0 = np.ceil((zin - lo[2]) / dz - 0.5).astype(int)
    k1 = np.floor((zout - lo[2]) / dz - 0.5).astype(int)
    diff = np.zeros((nx * ny, nz + 2), dtype=np.int32)
    ok = k1 >= k0
    np.add.at(diff, (cin[ok], k0[ok]), 1)
    np.add.at(diff, (cin[ok], k1[ok] + 1), -1)
    return (np.cumsum(diff, axis=1)[:, :nz] > 0).reshape(nx, ny, nz), dxy, dz


def erode(a, r, axis):
    out = a.copy()
    for s in range(1, r + 1):
        out &= np.roll(a, s, axis) & np.roll(a, -s, axis)
    return out


def slicer_mass(path, perim=2.5, tb_layers=5, infill=0.15):
    t = load(path)
    vol_stl = volume(t)
    sol, dxy, dz = voxel_solid(t)
    vv = sol.sum() * dxy * dxy * dz
    deep = erode(erode(sol, int(round(perim / dxy)), 0), int(round(perim / dxy)), 1)
    deep = erode(deep, tb_layers, 2)
    vd = deep.sum() * dxy * dxy * dz
    scale = vol_stl / vv
    shell = vol_stl - vd * scale
    est = shell + vd * scale * infill
    return dict(vol_stl_cm3=vol_stl / 1000, vol_voxel_ratio=scale, deep_cm3=vd * scale / 1000,
                mass_full_g=vol_stl / 1000 * RHO, mass_est_g=est / 1000 * RHO)


# ------------------------------------------------------------------ overhangs
def overhang_levels(t, min_area=25.0):
    n = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
    ar = np.linalg.norm(n, axis=1) / 2
    nz = n[:, 2] / np.maximum(np.linalg.norm(n, axis=1), 1e-12)
    zc = t[:, :, 2].mean(1)
    flat = (nz < -0.999) & (t[:, :, 2].max(1) - t[:, :, 2].min(1) < 1e-6)
    steep = (nz < -0.72) & ~flat              # slanted down-facing faces steeper than 45 deg overhang
    res = {}
    for z, a in zip(np.round(zc[flat], 2), ar[flat]):
        res[z] = res.get(z, 0) + a
    flat_levels = {z: a for z, a in res.items() if a >= min_area and z > 0.01}
    return flat_levels, float(ar[steep].sum())


def main():
    STL.mkdir(exist_ok=True)
    (HERE / "check").mkdir(exist_ok=True)
    log = []
    def P(s=""):
        print(s); log.append(s)

    summary = {}
    for v in ("cow", "sheep"):
        P(f"==================== {v} ====================")
        summary[v] = {}
        for part in ("base", "lid", "saddle", "plate"):
            out = STL / f"qamqor_v1_{v}_{part}.stl"
            so = scad(v, "saddle_print" if part == "saddle" else part, out)
            if part == "saddle":
                for ln in so.splitlines():
                    if "SADDLE" in ln:
                        P("   " + ln.strip())
            t = load(out)
            lo, hi = bbox(t)
            oe = open_edges(t)
            P(f"{out.name}: tri {len(t)}, open edges {oe}, bbox {hi[0]-lo[0]:.1f} x {hi[1]-lo[1]:.1f} x {hi[2]-lo[2]:.1f} mm, volume {volume(t)/1000:.1f} cm3")
            if part == "plate":
                P("   (plate = base + lid + saddle, saddle printed top face down)")
                fits = (hi[0] - lo[0] <= 256) and (hi[1] - lo[1] <= 256)
                P(f"   Bambu A1 256x256: {'FITS' if fits else 'DOES NOT FIT'}")
                summary[v]["plate_fits"] = fits
                summary[v]["plate_bbox"] = [round(x, 1) for x in (hi - lo)]
            else:
                m = slicer_mass(out)
                m["open_edges"] = oe
                m["bbox"] = [round(x, 1) for x in (hi - lo)]
                m["grams_est"] = round(m["mass_est_g"], 1)
                m["cost_tenge"] = round(m["mass_est_g"] * PRICE)
                summary[v][part] = m
                P(f"   volume {m['vol_stl_cm3']:.1f} cm3 (voxel ratio {m['vol_voxel_ratio']:.3f}), deep infill zone {m['deep_cm3']:.1f} cm3")
                P(f"   PETG solid {m['mass_full_g']:.0f} g | slicer-like estimate {m['mass_est_g']:.0f} g | {m['cost_tenge']} tenge")
                if part == "saddle":
                    pts = t.reshape(-1, 3)
                    # vertical ray through the bbox centre: lowest surface hit above the bed plane = bowl at the centre
                    cx, cy = (pts[:, 0].min() + pts[:, 0].max()) / 2, (pts[:, 1].min() + pts[:, 1].max()) / 2
                    hits = []
                    for tri in t:
                        (x1, y1, z1), (x2, y2, z2), (x3, y3, z3) = tri
                        d = (y2 - y3) * (x1 - x3) + (x3 - x2) * (y1 - y3)
                        if abs(d) < 1e-9:
                            continue
                        a = ((y2 - y3) * (cx - x3) + (x3 - x2) * (cy - y3)) / d
                        b = ((y3 - y1) * (cx - x3) + (x1 - x3) * (cy - y3)) / d
                        if a >= -1e-9 and b >= -1e-9 and 1 - a - b >= -1e-9:
                            hits.append(a * z1 + b * z2 + (1 - a - b) * z3)
                    centre = float(min(h for h in hits if h > 0.5))   # z=0 is the flat top on the bed
                    m["centre_thickness_mm"] = round(centre, 2)
                    P(f"   thickness at the centre of the bowl: {centre:.2f} mm (requirement >= 3.0 minus facet error 0.05) -> {'OK' if centre >= 2.95 else 'FAIL'}")
                    m["tpu_est_g"] = round(m["mass_est_g"] * RHO_TPU / RHO, 1)
                    m["tpu_cost_tenge"] = round(m["tpu_est_g"] * TPU_PRICE)
                    P(f"   TPU 95A (1.21) estimate {m['tpu_est_g']} g, ~{m['tpu_cost_tenge']} tenge at 15000/kg [price not verified]")
                fl, steep = overhang_levels(t)
                P("   down-facing flat levels >= 25 mm2 (bridges / roofs): " + (", ".join(f"z={z}: {a:.0f} mm2" for z, a in sorted(fl.items())) or "none"))
                P(f"   slanted faces overhanging more than 45 deg: {steep:.0f} mm2")
        # groove
        gout = STL / "_groove.stl"
        scad(v, "groove", gout)
        gv = volume(load(gout))
        glen = gv / (3.2 * 1.875)
        P(f"groove volume {gv/1000:.2f} cm3 -> centre line ~{glen:.0f} mm; cord with 10 mm overlap ~{glen+10:.0f} mm")
        summary[v]["cord_mm"] = round(glen + 10)
        # interference
        tmp = STL / "_c.stl"
        bad = []
        def vol_of(part, **d):
            o = scad(v, part, tmp, **d)
            if not tmp.exists():
                return 0.0
            return volume(load(tmp)) if tmp.stat().st_size > 200 else 0.0
        P("-- interference (volume in mm3, 0 = none; contact faces count as 0)")
        for i in range(NCOMP):
            vb = vol_of("chk_comp_base", comp_a=i)
            vl = vol_of("chk_comp_lid", comp_a=i)
            P(f"   {COMP_NAMES[i]:14s} vs base {vb:8.2f}   vs lid {vl:8.2f}")
            if abs(vb) > 1.0 or abs(vl) > 1.0:
                bad.append((COMP_NAMES[i], vb, vl))
        vsb = vol_of("chk_saddle_base")
        vsa = vol_of("chk_saddle_all")
        P(f"   saddle vs base (placed): {vsb:.2f} mm3; saddle vs base+lid+all components: {vsa:.2f} mm3")
        summary[v]["saddle_vs_base"] = vsb
        summary[v]["saddle_vs_all"] = vsa
        vbl = vol_of("chk_base_vs_lid")
        P(f"   base vs lid (placed): {vbl:.2f}")
        ctrl = vol_of("chk_control")
        P(f"   positive control (cell +1 mm vs base): {ctrl:.1f} mm3 (must be > 0, proves the check can see overlaps)")
        pairs = []
        for i, j in itertools.combinations(range(NCOMP), 2):
            pv = vol_of("chk_pair", comp_a=i, comp_b=j)
            if abs(pv) > 1.0:
                pairs.append((COMP_NAMES[i], COMP_NAMES[j], pv))
        P(f"   component pairs checked: 45, overlapping: {pairs or 'none'}")
        summary[v]["interference_bad"] = bad
        summary[v]["pairs_bad"] = pairs
        summary[v]["control_ok"] = ctrl > 1.0
        summary[v]["base_vs_lid"] = vbl
        if tmp.exists():
            tmp.unlink()
        gout.unlink()

    # v0.6 for comparison, same method
    P("==================== v0.6 (hardware/enclosure/stl), same voxel method ====================")
    old = {}
    for name in ("qamqor_base.stl", "qamqor_lid.stl"):
        p = OLD / name
        if p.exists():
            m = slicer_mass(p)
            old[name] = m
            P(f"{name}: volume {m['vol_stl_cm3']:.1f} cm3, PETG solid {m['mass_full_g']:.0f} g, slicer-like estimate {m['mass_est_g']:.0f} g")
    summary["v06"] = old
    (HERE / "check" / "results.txt").write_text("\n".join(log), encoding="utf-8")
    (HERE / "check" / "results.json").write_text(json.dumps(summary, indent=1, default=str), encoding="utf-8")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()

// =====================================================================
//  Qamqor collar enclosure v1 (draft) - one parametric file, two variants.
//  OpenSCAD 2021.01.  Units: mm.
//
//  variant = "cow" | "sheep"
//  part    = base | saddle | lid | plate | assembly | exploded | section | section_y | components
//            | chk_all_vs_base | chk_all_vs_lid | chk_base_vs_lid | chk_control
//            | chk_pair  (with comp_a, comp_b)
//
//  Axes: X = along the strap (collar circumference), Y = along the neck
//        (strap width), Z = up (away from the animal).
//  Base prints bottom-down, open side up.  Lid prints sealing-face-down,
//  outer face up.  No supports inside, no hinge pin.
//  Everything marked [CHECK] is an assumption, not a verified fact.
// =====================================================================

variant = "cow";
part    = "assembly";
comp_a  = 0;      // component indexes for part="chk_pair"
comp_b  = 1;
cell_override = ""; // "", "21700" or "18650" (sheep default is 18650 per plan)

cow = (variant == "cow");
$fn = 36;
eps = 0.01;

// ---------------------------------------------------------------------
//  1. Strap and underside channel (strap carries the load, not the box)
// ---------------------------------------------------------------------
strap_w   = cow ? 50 : 25;      // BioThane width, plan section 3
strap_t   = cow ? 3.5 : 2.2;    // strap thickness  [CHECK: 05-animal-fit: 3.0-3.5 cow, 1.8-2.2 sheep]
ch_side   = 1.0;                // clearance per side of the strap
ch_top    = 0.6;                // clearance above the strap
lip_t     = 1.6;                // retaining lip thickness (lies on the bed)
lip_w     = cow ? 4.0 : 3.0;    // lip overlap over the strap edge
ch_w      = strap_w + 2*ch_side;
z_fb      = lip_t + strap_t + ch_top;   // underside of the floor

// ---------------------------------------------------------------------
//  2. Walls, sealing, screws
// ---------------------------------------------------------------------
wall      = 3.0;      // sealed wall (plan: 3 mm)
floor_t   = 3.0;
lid_t     = 4.0;      // lid plate: stiff because it bridges the screw pitch
Ro        = cow ? 12 : 10;   // vertical corner radius of the outline
cb        = 4.0;      // 45-degree chamfer at the bottom edge (animal side)
ct        = 3.0;      // 45-degree chamfer at the lid top edge

cord_d    = 2.5;      // silicone cord
cord_comp = 0.25;     // compression
groove_w  = 3.2;
groove_d  = cord_d*(1-cord_comp);   // 1.875
groove_o  = 1.5;      // outer edge of groove from outline

ledge_in  = 3.2;      // sealing land grows inward from the 3 mm wall
rim_h     = 2.0;      // vertical part of the land
lstep     = 0.4;      // 45-degree stair under the land
lsteps    = 8;

ear_r     = 4.6;      // boss radius (D9.2) outside the groove
insert_d  = 4.0;      // M3x5.7 heat-set insert hole [CHECK vs insert datasheet]
insert_dp = 7.0;
screw_clr = 3.4;
screw_cb_d= 6.4;      // M3 pan head ISO 7985
screw_cb_h= 2.0;
Rk        = 7.8;      // groove detour outer radius around a boss
Rp        = 9.3;      // solid land radius around a boss
ear_drop  = 9.0;      // vertical depth of the boss column

// ---------------------------------------------------------------------
//  3. Components (all [CHECK] unless stated)
// ---------------------------------------------------------------------
cell_type = (cell_override != "") ? cell_override : (cow ? "21700" : "18650");
cell_d    = (cell_type == "21700") ? 21.5 : 18.6;
cell_len  = (cell_type == "21700") ? 70.5 : 65.3;
cell_r    = cell_d/2;
cell_end  = 3.5;      // spring/tab/holder clearance per end [CHECK]
cell_gap  = 0.8;      // under the cell
cell_clr  = 0.25;
arm_t     = 1.8;      // cradle snap arm thickness
rib_t     = 3.0;
snap_h    = 3.5;      // arm top above cell axis (opening < cell diameter)

bd        = [66, 28, 1.6];   // Heltec Wireless Tracker V2 PCB [CHECK: no dimensions in repo]
bd_top_h  = 3.0;             // tallest parts on top besides the patch [CHECK]
patch     = [25, 25, 4];     // GNSS patch [CHECK]
patch_dx  = 18;              // patch centre from board centre along X [CHECK]
patch_gap = 1.0;             // patch top to lid underside (thin skin above)
chg       = [24, 23, 4.5];   // Adafruit bq24074 #4755 [CHECK]
amp       = [20, 18, 3.5];   // MAX98357A breakout [CHECK]
spk_d     = cow ? 40 : 23;   // speaker diameter (cow: existing D40; sheep [CHECK])
spk_h     = cow ? 6 : 4.5;
foam      = 1.5;             // foam ring between speaker and lid
motor_d   = 11;              // coin vibration motor [CHECK: existing D11]
motor_h   = 3.5;
silica    = [25, 14, 4];
ant       = [40, 1.2, 10];   // 868 MHz flex antenna [CHECK]

// solar panel on top
panel     = cow ? 60 : 40;   // sheep: 02-power 40x40 estimate (target 60x50) [CHECK]
panel_t   = 3.0;             // [CHECK]
p_clr     = 0.6;
p_rim     = 2.0;             // lip around the panel pocket
p_depth   = 1.2;             // pocket depth
gap_pg    = 16;              // panel to GNSS dish (06: 15-25 mm)
gnss_gap_s= 8;               // GNSS dish to sound port zone
skin      = 1.4;             // GNSS skin 1.2-1.6
dish      = patch[0] + 4;
spk_port  = spk_d - 8;       // outer diameter of the slot rosette
spk_dx    = -2;              // speaker body is shifted away from the +X wall land (port stays put)
m_e       = 6;               // end margin (3 chamfer + 3)
yk        = 4.0;             // keep-out from the side walls (mid bosses)
vent_d    = 12.2;            // M12x1.5 membrane vent
vent_nut  = 17;

// ---------------------------------------------------------------------
//  4. Derived dimensions (the size comes from the contents)
// ---------------------------------------------------------------------
vent_hc = 0.3 + vent_nut + rim_h + lsteps*lstep + 0.5;   // vent nut zone must sit below the sealing land
Hc    = max(cell_gap + cell_d + 1.0, vent_hc);  // cavity height: cell + 1 mm to lid, or the vent nut
z_ft  = z_fb + floor_t;
z_s   = z_ft + Hc;                   // sealing plane
H_tot = z_s + lid_t;

pw         = panel + p_clr;
cradle_len = cell_len + 2*cell_end + 2*rib_t;
L_top = m_e + (pw + 2*p_rim) + gap_pg + dish + gnss_gap_s + spk_port/2
        + spk_d/2 + spk_dx + wall + ledge_in + 0.5;
L_in  = 2*wall + 3.5 + cradle_len + 3 + motor_d + 3 + 3 + spk_d + 1;
L     = ceil(max(L_top, L_in));
cell_row  = cell_d + 2*arm_t + 2*cell_clr;
W_top = pw + 2*p_rim + 2*ct;
W_in  = 2*(wall + yk) + cell_row + 2 + bd[1] + 1;
W_str = ch_w + 2*(lip_w + 2);
W_rows= wall + yk + arm_t + cell_clr + 2*cell_r + 3.6 + Rp + bd[1] + 0.6;  // cell row + board row + mid-boss land
W     = ceil(max(W_top, W_in, W_str, W_rows));

x0    = -L/2;
x_pan = x0 + m_e + p_rim + pw/2;
x_gns = x0 + m_e + 2*p_rim + pw + gap_pg + dish/2;
x_spk = x_gns + dish/2 + gnss_gap_s + spk_port/2;
yA    = -(W/2 - wall - yk - arm_t - cell_clr - cell_r);   // cell row
yB    =  (W/2 - 2 - Rp - 0.6 - bd[1]/2);                    // board row: clear of the +Y mid boss land
x_cr0 = x0 + wall + 3.5;                                  // cradle start
x_cell= x_cr0 + rib_t + cell_end + cell_len/2;
z_cell= z_ft + cell_gap + cell_r;
z_bd  = z_s - patch_gap - patch[2] - bd[2];               // PCB underside
x_bd  = x_gns - patch_dx;
x_gl  = x_cr0 + cradle_len;                               // cradle end
x_mot = (x_gl + (x_spk + spk_dx - spk_d/2))/2;
x_vent= max(x_mot, x_gl + vent_nut/2 + 1);
z_vent= z_ft + 0.3 + vent_nut/2;   // nut zone (D17) just clears the floor
x_sil = x0 + wall + 5.4 + silica[0]/2;                      // silica pack centre (behind the antenna stubs)
z_spk = z_s - foam - spk_h;                               // speaker underside

function ears() = concat(
  [for (sx=[-1,1], sy=[-1,1]) [sx*(L/2-Ro+Ro*0.70711), sy*(W/2-Ro+Ro*0.70711)]],
  [[0, W/2-2], [0, -(W/2-2)]]);
EARS = ears();
n_screws = len(EARS);

// ---------------------------------------------------------------------
//  5. 2D helpers
// ---------------------------------------------------------------------
module rr(l, w, r) {
  hull() for (sx=[-1,1], sy=[-1,1]) translate([sx*(l/2-r), sy*(w/2-r)]) circle(r=r);
}
module cav2d() { rr(L-2*wall, W-2*wall, Ro-wall); }

module groove2d() {
  union() {
    difference() {
      difference() { offset(r=-groove_o) rr(L,W,Ro); offset(r=-(groove_o+groove_w)) rr(L,W,Ro); }
      for (E=EARS) translate(E) circle(r=Rk);
    }
    intersection() {
      offset(r=-(groove_o-0.05)) rr(L,W,Ro);
      union() for (E=EARS) translate(E) difference() { circle(r=Rk+0.2); circle(r=Rk-groove_w); }
    }
  }
}

// ---------------------------------------------------------------------
//  6. Base
// ---------------------------------------------------------------------
z_c1 = z_s - rim_h - lsteps*lstep;

module outer_body() {
  hull() {
    linear_extrude(eps) rr(L-2*cb, W-2*cb, Ro-cb);
    translate([0,0,cb]) linear_extrude(z_s-cb) rr(L, W, Ro);
  }
}

module cavity() {
  translate([0,0,z_ft]) linear_extrude(z_c1 - z_ft + eps) cav2d();
  for (j=[0:lsteps-1]) translate([0,0,z_c1 + j*lstep]) linear_extrude(lstep+eps)
    difference() {
      offset(r=-(j+1)*lstep) cav2d();
      for (E=EARS) translate(E) circle(r=Rp - (lsteps-1-j)*lstep);
    }
  translate([0,0,z_s-rim_h]) linear_extrude(rim_h+1)
    difference() {
      offset(r=-ledge_in) cav2d();
      for (E=EARS) translate(E) circle(r=Rp);
    }
}

module ear_col(E) {
  inside = (norm(E) < 1e-6) ? [0,0] : -E/norm(E);
  mid = (abs(E[0]) < 1e-6);          // mid-side bosses sit inside the wall
  Ew = mid ? E : E + inside*1.5;
  drop = mid ? ear_r : ear_r + 1.5;
  hull() {
    translate([E[0],E[1],z_s-ear_drop]) cylinder(r=ear_r, h=ear_drop);
    translate([Ew[0],Ew[1],z_s-ear_drop-drop]) cylinder(r=0.6, h=0.4);
  }
}

module strap_channel() {
  difference() {
    translate([-L/2-1, -ch_w/2, -1]) cube([L+2, ch_w, z_fb+1]);
    for (s=[-1,1]) translate([-L/2-2, s>0 ? ch_w/2-lip_w : -ch_w/2, -0.5]) cube([L+4, lip_w, lip_t+0.5]);
  }
}

// internal fixtures (all printed without supports)
module cradle() {
  rc = cell_r + cell_clr;
  zt = z_cell + snap_h;
  // end stops
  for (sx=[0,1]) translate([sx==0 ? x_cr0 : x_cr0+cradle_len-rib_t, yA-cell_r-arm_t-cell_clr, z_ft-eps])
    cube([rib_t, cell_row, (z_cell - z_ft)]);
  // three snap ribs
  for (xr=[x_cell-cell_len/2+8, x_cell, x_cell+cell_len/2-8])
    difference() {
      translate([xr-rib_t/2, yA-cell_r-arm_t-cell_clr, z_ft-eps]) cube([rib_t, cell_row, zt-z_ft+eps]);
      translate([xr-rib_t, yA, z_cell]) rotate([0,90,0]) cylinder(r=rc, h=2*rib_t);
    }
}
module corner_posts(cx, cy, l, w, h, z0, t=1.6, a=5) {
  // four L-shaped corner brackets around a rectangular module
  for (sx=[-1,1], sy=[-1,1]) translate([cx+sx*(l/2+0.3), cy+sy*(w/2+0.3), z0])
    union() {
      translate([sx>0?0:-t, sy>0?0:-a, 0]) cube([t, a, h]);
      translate([sx>0?-a:0, sy>0?0:-t, 0]) cube([a, t, h]);
    }
}
module board_posts() {
  // tall posts carry the Heltec board with the GNSS patch under the lid skin
  for (sx=[-1,1], sy=[-1,1]) {
    px = x_bd + sx*(bd[0]/2 - 1.5);
    py = yB + sy*(bd[1]/2 - 1.5);
    translate([px - 2.5, py - 2.5, z_ft - eps]) cube([5, 5, z_bd - z_ft + eps]);
    // L guard that locates the PCB edge (two outer sides)
    if (sx < 0) translate([px - 2.5 - 1.2, py - 2.5, z_ft-eps]) cube([1.2, 5+(sy>0?1.2:0), z_bd-z_ft+bd[2]+1.0+eps]);   // X stop on the -X end only
    if (sy > 0) translate([px - 2.5 - (sx<0?1.2:0), py + 2.5, z_ft-eps]) cube([5+1.2, 1.2, z_bd-z_ft+bd[2]+1.0+eps]);   // Y stop on the +Y side only
  }
}
module speaker_posts() {
  for (a=[90,210,330]) translate([x_spk + spk_dx + 0.7*spk_d/2*cos(a), 0.7*spk_d/2*sin(a), z_ft-eps])
    cylinder(d=6, h=z_spk - z_ft - 0.05);
}
module motor_pocket() {
  translate([x_mot, yA, z_ft - eps]) difference() {
    cylinder(d=motor_d+3.2, h=motor_h+1.2+eps);
    translate([0,0,-0.5]) cylinder(d=motor_d+0.5, h=motor_h+3);
    // open on two sides so the lead wires can leave
    for (a=[0,180]) rotate(a) translate([0,-2,-0.5]) cube([motor_d, 4, motor_h+3]);
  }
}
module antenna_slot() {
  // flat flex antenna stands against the -X end wall; three thin stubs keep it there
  for (yy=[-12, 0, 12])
    translate([x0+wall+1.9, yy-1.8, z_ft-eps]) cube([1.4, 3.6, 7]);
}

// vent hole: teardrop roof (flat 3 mm top) so no 12 mm bridge is printed
module vent_hole() {
  translate([x_vent, -W/2-1, z_vent]) rotate([-90,0,0]) hull() {
    cylinder(d=vent_d, h=wall+2);
    translate([-1.5, -(vent_d/2+1.9), 0]) cube([3, 0.1, wall+2]);
  }
}

module base() {
  difference() {
    union() {
      difference() { outer_body(); cavity(); }
      for (E=EARS) ear_col(E);
      // fixtures
      cradle();
      board_posts();
      speaker_posts();
      motor_pocket();
      corner_posts(x_bd-14, yB, chg[0], chg[1], 2.5, z_ft-eps);
      corner_posts(x_bd+16, yB, amp[0], amp[1], 2.5, z_ft-eps);
      corner_posts(x_sil, yB, silica[0], silica[1], 2.5, z_ft-eps);
      antenna_slot();
    }
    // sealing groove with the boss detours (M3 inserts stay outside)
    translate([0,0,z_s-groove_d]) linear_extrude(groove_d+1) groove2d();
    // heat-set insert holes (blind)
    for (E=EARS) translate([E[0],E[1],z_s-insert_dp]) cylinder(d=insert_d, h=insert_dp+1);
    // M12 membrane vent on the -Y wall (blind to the cavity, not to the floor)
    vent_hole();
    // strap channel under the floor
    strap_channel();
  }
}

// ---------------------------------------------------------------------
//  7. Lid (printed sealing-face-down; z=0 is the sealing plane)
// ---------------------------------------------------------------------
module lid_body() {
  hull() {
    linear_extrude(lid_t-ct) rr(L, W, Ro);
    translate([0,0,lid_t-eps]) linear_extrude(eps) rr(L-2*ct, W-2*ct, Ro-ct);
  }
  for (E=EARS) translate([E[0],E[1],0]) {
    cylinder(r=ear_r, h=lid_t-1.0);
    translate([0,0,lid_t-1.0]) cylinder(r1=ear_r, r2=ear_r-1.0, h=1.0);
  }
}
module lid() {
  x_g  = x0 + m_e + 2*p_rim + pw + gap_pg/2;   // gland dish x
  y_g  = yA;
  difference() {
    lid_body();
    // screws
    for (E=EARS) {
      translate([E[0],E[1],-1]) cylinder(d=screw_clr, h=lid_t+2);
      translate([E[0],E[1],lid_t-screw_cb_h]) cylinder(d=screw_cb_d, h=screw_cb_h+1);
    }
    // solar panel pocket
    translate([x_pan-pw/2, -pw/2, lid_t-p_depth]) cube([pw, pw, p_depth+1]);
    // GNSS dish: thin skin over the patch (cut from the top, skin stays)
    translate([x_gns-dish/2, yB-dish/2, lid_t-(lid_t-skin)]) cube([dish, dish, lid_t]);
    // wire channel panel -> gland dish and the gland (potting) dish
    translate([x_pan+pw/2-1, y_g-2, lid_t-p_depth]) cube([x_g-(x_pan+pw/2)+3, 4, p_depth+1]);
    translate([x_g-6, y_g-5, 1.6]) cube([12, 10, lid_t]);
    for (dy=[-2.5,2.5]) translate([x_g, y_g+dy, -1]) cylinder(d=2.6, h=4);
    // sound port: arc slots, acoustic membrane is glued on the inner face
    for (i=[0:7]) translate([x_spk, 0, -1]) rotate([0,0,i*45+5])
      rotate_extrude(angle=34) translate([spk_port/2-6, 0]) square([5.5, lid_t+2]);
  }
}

// ---------------------------------------------------------------------
//  7b. Optional saddle (neck pad). Assembled: top face on the base underside
//      (z=0), pad hangs below (z<0). Printed top-face DOWN, bowl facing up.
//      The strap runs through the BASE channel above it and presses the pad
//      to the neck (strap tension + friction hold it, no screws).
// ---------------------------------------------------------------------
neck_radius = cow ? 190 : 70;      // [CHECK] cow 190, sheep 70 requested; real neck radius unknown
pad_h       = cow ? 20 : 20;       // pad thickness at the ends (limits the sagitta)
pad_min     = 3.0;                 // pad thickness at the centre (never less)
pad_r_edge  = 3.0;                 // edge rounding
pad_shell   = 3.0;                 // plate and skin thickness
pad_rib     = 2.0;                 // rib thickness
pad_cell    = 8.0;                 // free pocket width (ceiling bridge <= 10)
Lp = L - 2*cb;  Wp = W - 2*cb;  Rp_ = Ro - cb;      // same outline as the base underside
function sag_of(R, c) = (R > c/2) ? R - sqrt(R*R - c*c/4) : c/2;
sag_raw = sag_of(neck_radius, Lp);
sag     = min(sag_raw, pad_h - pad_min);             // clamp: centre stays >= pad_min
R_eff   = (Lp*Lp/4 + sag*sag) / (2*sag);              // radius actually built
zc_pad  = -pad_min - R_eff;                           // axis height of the bowl cylinder

// pockets only where the free height is >= 2 mm (thickness >= 2*shell + 2)
x_pocket = sqrt(max(0, R_eff*R_eff - pow(R_eff - (2*pad_shell + 2 - pad_min), 2)));
module saddle_solid() {
  intersection() {
    minkowski() {
      difference() {
        translate([0,0,-pad_h-pad_r_edge-1]) linear_extrude(pad_h+1+pad_r_edge+3) offset(r=-pad_r_edge) rr(Lp, Wp, Rp_);
        translate([0, Wp, zc_pad]) rotate([90,0,0]) cylinder(r=R_eff+pad_r_edge, h=2*Wp, $fn=120);
      }
      sphere(r=pad_r_edge/cos(15), $fn=12);
    }
    translate([-Lp, -Wp, -pad_h-5]) cube([2*Lp, 2*Wp, pad_h+5]);   // cut everything above z=0
  }
}
module saddle() {
  pitch = pad_cell + pad_rib;
  difference() {
    saddle_solid();
    // closed pockets: plate pad_shell above, skin pad_shell under the bowl, ribs between
    difference() {
      translate([0,0,-pad_h-1]) linear_extrude(pad_h+1-pad_shell)
        intersection() {
          offset(r=-(pad_r_edge+pad_rib)) rr(Lp, Wp, Rp_);
          for (ix=[-9:9], iy=[-4:4]) if (abs(ix)*pitch - pad_cell/2 >= x_pocket) translate([ix*pitch, iy*pitch]) square([pad_cell, pad_cell], center=true);
        }
      translate([0, Wp, zc_pad]) rotate([90,0,0]) cylinder(r=R_eff+pad_shell, h=2*Wp, $fn=120);
    }
  }
}
module saddle_placed() { saddle(); }       // top face already at z=0 = base underside

// ---------------------------------------------------------------------
//  8. Component volumes (for interference checks and renders)
// ---------------------------------------------------------------------
module comp(i) {
  if (i==0) translate([x_cell, yA, z_cell]) rotate([0,90,0]) cylinder(d=cell_d, h=cell_len, center=true);
  if (i==1) { translate([x_bd-bd[0]/2, yB-bd[1]/2, z_bd]) cube([bd[0], bd[1], bd[2]+bd_top_h]);
              translate([x_gns-patch[0]/2, yB-patch[1]/2, z_bd+bd[2]]) cube(patch); }
  if (i==2) translate([x_bd-14-chg[0]/2, yB-chg[1]/2, z_ft+0.3]) cube(chg);
  if (i==3) translate([x_bd+16-amp[0]/2, yB-amp[1]/2, z_ft+0.3]) cube(amp);
  if (i==4) translate([x_spk + spk_dx, 0, z_spk]) cylinder(d=spk_d, h=spk_h);
  if (i==5) translate([x_mot, yA, z_ft+0.3]) cylinder(d=motor_d, h=motor_h);
  if (i==6) translate([x_sil-silica[0]/2, yB-silica[1]/2, z_ft+0.3]) cube(silica);
  if (i==7) translate([x0+wall+0.5, -ant[0]/2, z_ft+3.5]) cube([ant[1], ant[0], ant[2]]);
  if (i==8) translate([x_vent, -W/2+wall, z_vent]) rotate([-90,0,0]) cylinder(d=vent_nut, h=5);  // nut zone inside
  if (i==9) for (E=EARS) translate([E[0],E[1],z_s+lid_t-screw_cb_h]) {
              translate([0,0,0.2]) cylinder(d=5.6, h=1.6);
              translate([0,0,-8]) cylinder(d=3, h=8.2); }
}
NCOMP = 10;
module components() { for (i=[0:NCOMP-1]) color([0.2+0.08*i, 0.6, 0.9-0.07*i]) comp(i); }

// ---------------------------------------------------------------------
//  9. Assembly views
// ---------------------------------------------------------------------
module lid_placed() { translate([0,0,z_s]) lid(); }
module assembly(lift=0, open_lid=false) {
  color([0.25,0.27,0.3]) base();
  color([0.85,0.87,0.9]) translate([0,0,lift]) lid_placed();
  translate([0,0,lift*0.45]) components();
}

module saddle_print() { rotate([180,0,0]) saddle(); }   // flat top face on the bed, bowl up
// plate: base + lid; the saddle goes on the same plate when it fits 256 x 256
module plate() {
  base();
  translate([0, W+10, 0]) lid();
  if (plate_saddle) translate([0, -(W+10), 0]) saddle_print();
}
plate_saddle = true;

if (part == "base") base();
else if (part == "lid") lid();
else if (part == "saddle") saddle();
else if (part == "saddle_print") saddle_print();
else if (part == "plate") plate();
else if (part == "plate_nosaddle") { base(); translate([0, W+10, 0]) lid(); }
else if (part == "components") components();
else if (part == "assembly") assembly(0);
else if (part == "exploded") assembly(30);
else if (part == "closed_saddle") { assembly(0); color([0.9,0.55,0.2]) translate([0,0,-0.01]) saddle_placed(); }
else if (part == "exploded_saddle") { assembly(30); color([0.9,0.55,0.2]) translate([0,0,-30]) saddle_placed(); }
else if (part == "section_saddle") intersection() { union(){ assembly(0); color([0.9,0.55,0.2]) saddle_placed(); } translate([-L, 0, -pad_h-5]) cube([2*L, W, H_tot+pad_h+10]); }
else if (part == "chk_saddle_base") intersection() { saddle_placed(); base(); }
else if (part == "chk_saddle_all") intersection() { saddle_placed(); union() { base(); lid_placed(); for (i=[0:NCOMP-1]) comp(i); } }
else if (part == "section")
  intersection() { assembly(0); translate([-L, 0, -5]) cube([2*L, W, H_tot+10]); }
else if (part == "section_y")
  intersection() { assembly(0); translate([x_gns, -W, -5]) cube([L, 2*W, H_tot+10]); }
else if (part == "chk_all_vs_base") intersection() { base(); union() for (i=[0:NCOMP-1]) comp(i); }
else if (part == "chk_all_vs_lid")  intersection() { lid_placed(); union() for (i=[0:NCOMP-1]) comp(i); }
else if (part == "chk_base_vs_lid") intersection() { base(); lid_placed(); }
else if (part == "chk_control")     intersection() { base(); translate([x_cell, yA, z_cell]) rotate([0,90,0]) cylinder(d=cell_d+2, h=cell_len, center=true); }
else if (part == "chk_comp_base") intersection() { base(); comp(comp_a); }
else if (part == "chk_comp_lid") intersection() { lid_placed(); comp(comp_a); }
else if (part == "groove") linear_extrude(groove_d) groove2d();
else if (part == "chk_pair")        intersection() { comp(comp_a); comp(comp_b); }

echo(str("VARIANT=", variant, " L=", L, " W=", W, " H=", H_tot, " z_s=", z_s, " Hc=", Hc, " L_top=", L_top, " L_in=", L_in, " W_top=", W_top, " W_in=", W_in, " W_str=", W_str));
echo(str("screws=", n_screws, " groove_d=", groove_d, " cell=", cell_type, " x_gns=", x_gns, " x_spk=", x_spk, " x_bd=", x_bd, " x_mot=", x_mot, " yA=", yA, " yB=", yB, " z_bd=", z_bd));

echo(str("SADDLE neck_radius=", neck_radius, " sag_raw=", sag_raw, " sag=", sag, " R_eff=", R_eff, " clamped=", sag < sag_raw));

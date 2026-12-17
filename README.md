# tracker-top

Pile top-of-pile (ToP) height optimisation for single-axis solar trackers, with a master pile
database, daily survey import and a 3D view. A Rust port of `SLSQP_ToP.py`, built to be fast,
shareable as a single executable, and reusable on other projects.

Three ways to run it, one code base:

- **Browser version**: a web page (Edge, Chrome). The whole program runs inside the page
  (WebAssembly) and the database is stored in that browser, on that computer; nothing is sent to a
  server and nothing is installed. For computers that may not run programs.
- **`tracker-top`**: the desktop application. One executable that opens the same page in your
  browser, with the database in a file next to it.
- **`top`**: the original command-line optimiser (CSV in, CSV out), unchanged.

The desktop program and the browser version can share **one database** through a Google Drive
folder (or OneDrive, a network drive), with no server: see *Shared database*.

How the code works, for someone who codes a little but is not a Rust expert:
[docs/HOW-THE-CODE-WORKS.md](docs/HOW-THE-CODE-WORKS.md).

## Getting it

- **Download**: every push builds Windows, macOS and Linux versions. Open the repository's
  *Actions* tab, choose the latest *build* run and download `tracker-top-windows-x64` (or the
  macOS/Linux one) from *Artifacts*. Tags such as `v0.2.0` also publish them as a release.
  Windows may warn that the program is unsigned: *More info* → *Run anyway*.
- **Build it yourself** (needs [Rust](https://rustup.rs)):

  ```
  cargo build --release
  ./target/release/tracker-top          # the application
  ./target/release/top --help           # the command-line optimiser
  ```

## Browser version

Open the site (see *Publishing the browser version*), then use it exactly like the desktop
application below. Differences:

- The database lives in the browser's storage for that site, on that computer, unless it is
  shared (see *Shared database*: then every change is also written to the shared folder). Without
  sharing, **Settings → Database → Download a copy** regularly: clearing the browser's site data, or
  using another browser or computer, starts from an empty database. *Open a database file* loads a
  copy (from the browser version or the desktop program, which share the same file format).
- The watch folder (Settings) is chosen with the browser's folder picker (Edge, Chrome) and works
  while the page is open.
- Calculations run on one processor core: importing and optimising the 36,913-pile master list
  takes about 3 s.

### Publishing the browser version

The browser version is a folder of static files (`scripts/build-web.sh` builds it into
`target/web-dist/`; it needs `rustup target add wasm32-unknown-unknown` and
`cargo install wasm-bindgen-cli --version 0.2.130 --locked`). Any web server can host it; it does
not work opened from disk (`file://`).

With GitHub Pages: in the repository, *Settings → Pages → Source: GitHub Actions* (on a private
repository this needs a paid GitHub plan). The *browser version* workflow then publishes it at
`https://<account>.github.io/tracker-top/` on every push to `main`, and keeps the built folder as a
downloadable artifact for hosting it elsewhere (e.g. a company web server).

## Using the application

Run `tracker-top` (double-click on Windows). It creates `tracker-top.db` in the current folder
(use `--db <file>` to choose another; one database per project) and opens
<http://localhost:8770/>. Keep its window open while you work.

1. **Import → Master pile list**, once. Columns: pile ID, Easting, Northing, pile type, colour,
   and tracker, block, section, tracker type when available (without a Tracker column, the
   tracker is the pile ID without its last part: `P01.02.01.05` → `P01.02.01`). Excel or CSV.
2. **Import → LIDAR / design ground** (optional): elevations used for piles that have not been
   surveyed yet. A master list with a ground column loads it at the same time; `Z LIDAR_CF`
   (LIDAR with the planned cut/fill) is preferred over `Z LIDAR`, and the import report says
   which column was used.
3. **Import → Flood values** (optional, any time): see *Flood* below.
4. **Import → Daily survey report**, every day, or set a **watch folder** (below).
5. Trackers are **optimised automatically** after each import, as soon as every pile of a
   tracker has an elevation. Only trackers whose elevations or flood values changed are
   recomputed.
6. Read the **Results** (per tracker: status, profile chart, pile table), the **3D view**, the
   import history (bottom of *Import*), and the **Export** menu (top right): **Excel,
   everything** (sheets *Piles*, *Trackers*, *Imports*, *Settings*), **Excel, custom…** (your
   choice of columns, blocks and sheets, see *Custom export*), **CSV**, or **ArcGIS / QGIS**
   (GeoPackage, see *ArcGIS* below).

Tabs: *Overview* (share of trackers with a valid top of pile, ground elevations, **average
reveal**, a "to look at" list that opens the matching trackers in Results, progress by block,
last activity), *Results*, **Map** (2D plan, see below), *3D*, **Production** (dispatch and installation), **Plots** (see below), *Import* (drop zones and the
import history) and *Settings*, in four sections: **Design limits** (reveal window, angle limit,
rounding, flood, set-out), **Survey import** (matching tolerances, watch folder), **Outputs**
(installers' files, ArcGIS) and **Database** (backup, shared database).

**Columns**: the tables (progress by block, trackers, piles of a tracker, import history) have a
**Columns** button to choose what they show, with more columns available than shown by default
(section, tracker type, LIDAR-only piles, set-out shift and span check, survey date, new ground,
lowest top for flood…). The choice is kept in this browser.

**Results**: the top of the tab repeats the design limits from the settings (pile height min /
max / nominal, max angle change between spans, max cut/fill, flood rule). A tracker's profile
draws the survey ground (solid, a dot per surveyed pile) and the LIDAR ground (dashed), the top
of pile, the allowed band and the flood level; motor piles are an outlined square marked M (and
M in the pile table); each end is labelled with its compass direction (← S, N →).

**Slope warning**: every tracker gets its torque-tube slope, the mean of the absolute slopes of
its spans between the optimised tops of pile (%). Above *Settings → Design limits → Tracker & reveal → Warn when
the torque-tube slope is above* (6 % by default) the tracker is flagged ⚠: Slope column and
*Steep* filter in Results, tracker details, Overview tile, Excel (*Tube Slope (%)*, *Slope
Warning*) and the ArcGIS trackers layer. On the project file: 67 trackers above 6 %, the steepest
8.8 % (block 15). *Full screen* opens the profile over the whole window with pile numbers
(Esc closes it).

**Ground elevations**: for every pile the *Results* table, the pile details (Map, 3D view) and
the exports show both the latest **survey Z** (with its date) and the **LIDAR Z**, the one in use
in bold (the survey when there is one), and their difference.

**Precision**: calculated values (tops of pile, cut/fill, set-out positions and shifts) are
rounded to the **centimetre** (*Settings → Design limits → Tracker & reveal → Round … to*, 0.01 m; 0 keeps them
exact) and shown with 2 decimals; measured ground elevations keep 3. The rounding is part of the
calculation, not only of the display: each pile's top is chosen among the centimetre values next
to the exact optimum so that the angle limit, the reveal window, the flood minimum and the
cut/fill cap all still hold on the rounded values, and set-out positions are rounded before the
tracker is checked at them. On the project master file this gives 2,788 compliant and 4 graded
trackers (1 to 5 cm of cut/fill on two or three piles), against 2,791 and 1 with exact values.

The **average reveal** (Overview) is the mean height of the top of pile above the ground elevation
in use, over every pile with a result, with the lowest and highest values and the mean over the
surveyed piles only.

### The master database

One SQLite file holds everything:

| Part | Rule |
|---|---|
| **Piles** (the core: ID, tracker, block, section, tracker type, Easting, Northing, pile type, colour) | Immutable. A later master list may only *add* new pile IDs; a file that changes an existing pile is refused whole. Enforced by database triggers, not just by the app. |
| **Amendments** (corrections of pile type, colour, tracker type, description, part number) | Append-only, voidable. Applied on top of the piles, oldest first, each change kept with its value before. See *Amending the master list*. |
| **Imports** (every file, with its report) | Never deleted. A survey or LIDAR import can be *voided* (with a reason); its elevations stop being used and affected trackers are re-optimised. |
| **Elevations** (ground Z per pile per import) | Append-only. In use: the latest field survey of the pile, else its LIDAR / design value. |
| **Flood values** (per pile per import) | Append-only, voidable. In use: the latest one. Kept out of the core so they can be loaded or corrected later. |
| **Runs** (optimisation results) | Append-only. A tracker's current result is its latest run; results older than the current elevations or settings are flagged *out of date*. |

The same file imported twice is refused (it is recognised by content, not by name).

### Amending the master list

When the master list turns out wrong after surveys have come in (a few hundred piles change type,
say), there is no need to start a new database and import everything again. In *Import → Master
pile list*, **Amend pile types…** takes a file with the pile ID and the corrected columns:

- **What it can change**: pile type, colour, tracker type, description and part number of piles
  already in the master list. Only the columns in the file are compared; an empty cell changes
  nothing; the file may hold only the piles that change (or the whole amended master list).
- **What stays locked**: a pile's tracker, block, section, Easting and Northing. A file in which
  one of them differs from the master list, or with a pile the master list does not have (import
  new piles as a master list), is refused whole, so a wrong file cannot move piles.
- **Preview first**: what changes, from what to what, on how many piles and trackers, and how
  many trackers will be re-optimised. Nothing changes until you apply it, with a reason.
- **Kept and undoable**: the master list rows themselves are never touched; every change is
  recorded with its value before, and the amendments in use are applied on top of the master list
  wherever piles are read (results, map, exports, installers' files). *Master list amendments*
  (below the import history) lists them; **Void…** brings back the values before (or what a later
  amendment gives), and the file can then be applied again.
- **Everything else stays**: surveys, LIDAR, flood values, dispatch and installation ticks and
  installers' ticks are untouched. Trackers whose pile types or descriptions change are
  re-optimised (a type can change the reveal limits, the drop below the tube, or which pile is the
  motor pile); a colour, tracker type or part number change re-optimises nothing.
- **Shared database**: amendments and their voids reach the other computers like the imports.
  A database with an amendment is marked schema 6, so that an older program, which would use the
  original pile types, refuses to open it: update every computer that shares the database.

### Survey files

CSV, TXT, Excel (`.xlsx`, `.xls`, `.ods`), with or without a header row:

- Columns can be in any order. Headers are recognised in English and French (`Point`/`Nom`,
  `Easting`/`X`/`Est`, `Northing`/`Y`/`Nord`, `Elevation`/`Z`/`Altitude`/`TN`, `Code`, `Date`…),
  and the values then confirm or correct them:
  - the **pile ID column** is the one whose values match the most piles of the master list,
    wherever it is (e.g. point numbers first and the pile ID in the code/description column),
    including IDs inside text such as `P01.02.01.05_TN`;
  - **Easting / Northing** are the columns whose values equal those piles' design coordinates
    (so PENZD, PNEZD and swapped X/Y headers all work);
  - the **elevation** is the remaining numeric column closest to the site's ground levels.
- Files without a header row work the same way. The import report says which column was used
  for what.
- `,` `;` tab or space separators; decimal comma or point; UTF-8 or Windows-1252.
- Survey date: the one entered on the Import page, else the date in the file name
  (`2026-11-03`, `20261103`, `03.11.2026`…), else a Date column, else the import day. It becomes
  each pile's **survey date** (the day of its latest field survey): shown in the Production list,
  in a pile's details, in Results (*Survey date* column) and in the exports (*Survey Date*).

Each point is matched to a pile by ID (case-insensitive), or by position (nearest pile within
0.5 m) when the ID is unknown. Points more than 1 m from their pile's design position are
rejected (wrong ID), more than 0.10 m are flagged, and an elevation that changed by more than
0.30 m since the previous survey is flagged. Control points and other non-pile points are
skipped and listed in the import report. A file whose elevation column is `Z LIDAR` is refused
as a survey. All tolerances are in Settings.

### Flood

Each pile can have a flood value (metres): the **flood level** (water elevation, same datum as
the ground; the default) or the flood depth. Use the level: it does not depend on the ground,
which moves away from the LIDAR the flood study was based on. A file with both a depth and a
level column gives the one chosen in *Settings → Design limits → Flood*; a file with only the other kind is
refused rather than misread.

The project rule (*Settings → Design limits → Flood*): at the reference pile height (1.075 m) the lowest module
edge is 0.30 m above the ground, and it must stay 0.10 m (freeboard) above the flood level. So:

```
lowest allowed top = flood level + freeboard + (pile height - module clearance)
                   = flood level + 0.10 + (1.075 - 0.30) = flood level + 0.875 m
```

With a 1.075 m pile, water up to 0.30 - 0.10 = 0.20 m deep needs no raise; deeper, the pile is
raised by depth - 0.20 m (0.45 m of water: +0.25 m, pile 1.325 m, module 0.55 m above the
ground, 0.10 m above the water). The optimiser applies it as a lowest top for each pile: it
raises a pile only when its top would otherwise be lower (with the [1.20, 1.60] reveal window,
water up to 0.325 m deep needs no raise). If the flood needs a reveal above the maximum, the
optimiser adds fill (tracker *Graded*), and if that would exceed the cut/fill cap the tracker is
*Non-compliant*.

Load the values with **Import → Flood values** (pile ID plus a column such as `Flood`,
`Flood depth (m)`, `Flood level`, `Inondation`, `PHE`), or as a `Flood` column of the master list.
A newer file replaces older values; a wrong one can be voided. Results show the flood level in
the tracker profile (dashed line, raised band), the pile table (▲ = raised), the 3D view (water
surface, *Flood* colouring) and the Excel export.

### Set-out (new x, y of each pile)

The layout's distance between two consecutive piles is the length of the torque-tube span
between them (the layout is drawn flat: spans are nominal lengths such as 9.415 m). Once the tops
are optimised, a span between tops that differ by `dz` covers only `sqrt(L² - dz²)` on the ground,
so the piles must move along the tracker:

- the **motor pile** (pile type `HMP`/`SMP`…, or "Motor") keeps its design position; a tracker
  without exactly one motor pile is anchored on its middle pile;
- the other piles slide along the tracker axis towards it, span by span;
- the tracker is **re-optimised on the new spacing** until the positions move by less than
  0.1 mm, then **verified** at the final positions: true angle changes within the limit (else the
  tracker is *Non-compliant*), and every span's length along the tube equal to its design length
  (*Span check*).

Results show the set-out Easting/Northing and the shift (mm) of every pile, the fixed pile and the
largest shift of each tracker; piles moving more than 0.10 m are highlighted (Settings → Design limits → Set-out,
where the calculation can also be turned off). On the project master file the largest shift of a
tracker is 11.5 mm (median), 98 mm (95th percentile) and 215 mm at most (steep 15-pile trackers).
The Excel/CSV exports carry `Set-out Easting`, `Set-out Northing`, `Shift Along Tracker (m)`, and
the ArcGIS export draws piles at their set-out position.

### Tracker technologies (Nextracker, ATI)

**Settings → Design limits → Tracker technology** says where the heights are given:

- **The tops of pile** (Nextracker NX Horizon / XTR, the default): every pile ends at the tube; the
  window is the **reveal** (top of pile above the ground).
- **The torque tube** (ATI OmniTrack): pile types sit at different depths below the tube. The
  optimiser works on the tube: the window is the **tube height above the ground (TTH)**, and the
  angle limit, set-out, flood rule and row alignment apply to the tube. Each pile's **top = tube −
  its type's drop**, rounded to the centimetre (what the installers drive to).

Its **Pile types** table lists the master list's types with their number of piles, each one's
**drop below the tube** (tube mode) and whether it **carries the drive** (the motor pile, kept fixed
by the set-out; a type without a rule is a motor pile when its name says so: `HMP`, `SMP`, "Motor").

**An ATI layout fills this in on import.** A master list with both tube and pile-top elevations
(`Z TT` and `Z Pile`) gives each type's drop (median of Z TT − Z Pile), and the type found exactly
once in nearly every tracker is the drive; a project still on the default settings is switched to
heights on the torque tube. On the GESF list (76,286 piles, 4,970 trackers `PCS5.34-S02-R01`):
**BG** (bearing) 0.112 m below the tube, **CS** (centre structure, the drive) 0.981 m below. Its
**Row TTH** column gives each row's own design height (1.47 m for 71,431 piles, 1.67 m for 4,571,
1.81 m for 284): each row's window is the same offsets around its own height, and the nominal TTH
becomes the most common one. *Description* and *Part Number* are kept (pile table, exports).
Semicolon files with decimal commas are read as they are.

Checked on that list: the tops come out within 3 mm of the designer's `Z Pile` for both types
(median; centimetre rounding), every tracker is anchored on its CS pile, and the TTH is the row's
design height for 98 % of piles. Exports have *Tube Z*, *Pile Stick-up* (top above the ground),
*Design Height*, *Description* and *Part Number* columns, and the reveal column is headed *Tube
Height TTH (m)*. Results, the profile (tube line, each pile's top below it), the Map and the 3D view
use the same words.

The design limits are the project's own. Besides the window and the angle change between spans:

- **Pile limits** (same card): each pile part's (the master list's *Description*, else its pile type)
  own **lowest and highest reveal**, e.g. a clearance under the modules or the driveline, or the pile
  length minus its minimum embedment. They narrow the window at that pile (in tube mode, plus the
  type's drop). *Load from a file* reads a CSV: part; lowest reveal; highest reveal (one line each;
  a header and further columns are ignored).
- **Max slope of one span** and **of a whole tracker** (first pile to last), in degrees (ATI: local
  torque-tube slope LTTS < 15°, average ATTS < 8.5°); 0 = no limit. Kept by the optimiser and
  checked on the rounded result.

For GESF (ATI OmniTrack, constraints of `GESF-piles`): angle change < 1°, span ≤ 15°, tracker ≤
8.5°, tube height at most the row's design height (highest offset 0) and pile limits per part:
lowest reveal BG 1.112 m / CS 0.251 m (350 mm module clearance), highest = the smaller of the
maximum tracker height (BG 1.356 / 1.559 / 1.699 m, CS 0.495 / 0.698 / 0.838 m for the 1.47 / 1.67
/ 1.81 m rows) and pile length − minimum embedment (only *1.81 Interior W8X10 BH 3.74 m* is
tighter: 1.680 m). With those, every pile keeps its limits; 4,959 trackers are compliant and 11 need
cut/fill where the LIDAR has a mound or dip the designer's layout did not keep within the limits
either (e.g. PCS10.64-S01-R01: tube 1.15 – 2.10 m over the ground in a 1.81 m row). The flood rule
(Settings > Flood) applies to the tube: 100 mm freeboard and 0.874 m from the tube to the lowest
module edge (a reference tube height of 1.224 m with 0.350 m module clearance).

### Neighbouring rows (alignment)

When the trackers backtrack in the early morning and late evening, a row that sits lower than the
line through its two neighbours (a *kink*), or whose height step to a neighbour changes along the
row, gets shade the backtracking cannot avoid; a steady slope across the rows is fine (the tracker
controller allows for it). **Settings → Design limits → Neighbouring rows → Align each row with its
neighbouring rows** (off by default) pulls every top towards the line through the rows on either
side at the same Northing (beside one row only: parallel to it):

- inside every limit (reveal window, angle change, cut/fill, flood): the target is aimed at least
  2 cm inside the reveal window, so the pull never adds cut/fill, and a tracker whose result would
  get worse (cut/fill, a limit) gets a weaker pull, or none;
- rows are the tracker columns one row pitch apart (found from the data: 5.40 m here); a road gap
  breaks the neighbourhood; neighbours across a block boundary count;
- rows are solved again in up to 8 rounds while their neighbours move; after an import only the
  trackers around the new data move, and a tracker whose tops change by less than a millimetre
  keeps its result (so no new revision of an installers' file for nothing).

**Issued to installers**: tick a block in the Overview's *Progress by block* table (*Issued*
column) once its heights have gone to the installers. An issued block **keeps its tops**: it is
not moved for its neighbours, not by *Optimise* with Shift, nor when alignment is switched on or
off; the rows around it align to it. Its trackers are only optimised again when their own
elevations or settings change (a new survey of its piles; then the next revision of its file is
written as before). Unticking asks for confirmation. Ticks are shared with the other computers
(shared database).

Results: the **Off rows (cm)** column (shown when alignment is on; Columns button otherwise) gives
each tracker's largest distance of a top from the line through its neighbours, and the pile table
gives it per pile; the **Map** colours piles or trackers by it.

On the project (LIDAR ground, 2,792 trackers): kinks across three rows go from 2.0 / 7.0 / 17 cm
(median / 90th / 99th percentile) to 1.0 / 3.0 / 7 cm (1 cm is the centimetre rounding), the
height step changing along a pair of rows from 2.3 / 7.8 / 16.8 cm to 1.5 / 5.6 / 12.8 cm; the
reveals spread more (standard deviation 1.7 cm → 4.4 cm, mean 1.45 m, 0.2 % of piles at a window
limit) and the statuses do not change (2,788 compliant, 4 graded). Switching it on aligns the
whole site in about 2 s on four cores (7.6 s on one; the browser version works in the
background).

### ArcGIS

The **ArcGIS** button downloads a GeoPackage (`.gpkg`, OGC standard) with two layers:

- `piles`: 3D points at each pile's set-out position and top of pile (design position and ground
  when not optimised yet), with every attribute: IDs, tracker type, pile type and colour, design and
  set-out coordinates and shift, ground elevation and its source, survey offset, flood value /
  level / minimum top, cut/fill, ToP, reveal, angle change, tracker status;
- `trackers`: 3D lines through the pile tops, with status, largest angle and cut/fill, flood counts;
- `blocks`: the outline of each block (polygon), with its number of piles, trackers and surveyed
  piles.

The coordinate system is **GDA2020 / MGA zone 56 (EPSG:7856)** by default; another one can be set in
**Settings → Outputs → ArcGIS export** (EPSG code). Then:

- **ArcGIS Pro**: *Add Data* → the `.gpkg` file (or drag it onto the map / a local scene).
- **ArcGIS Online / Portal**: *Content → New item* → the `.gpkg` → *Create a hosted feature layer*.
  To publish a newer export later and keep the same layer and its maps, open the layer's item
  page → *Update data* → *Overwrite entire layer* with the new file.
- **QGIS** opens it directly too.

### Dispatch and installation (Production tab)

The **Production** tab (right of Results) lists the piles, tracker by tracker: pile ID, tracker,
block, **Surveyed** (the survey date), **Dispatched** and **Installed** (with their dates), with the
totals at the top and filters (search, block, not dispatched / dispatched / installed).

**Ticking asks for the date** it happened on site (today by default, not in the future), for one
pile, a tracker or a selection alike; cancelling leaves the piles as they were. That date is what
the lists, the map and the exports (*Dispatched On*, *Installed On*) show. Unticking asks nothing.

- **One pile**: tick its box. Also in a pile's details on the Map or in 3D.
- **A whole tracker**: tick the box on the tracker's line (its piles shown in the list).
- **Several at once**: select piles or trackers with the boxes on the left (or hold **Shift and
  drag a box on the Map**, Shift + Ctrl to add); a bar then offers *Mark dispatched*, *Mark
  installed* and *Undo*.

Every tick is recorded with its date and the computer's name (never deleted: unticking is a new
record) and shared with the other computers like the imports. Results can show *Dispatched* /
*Installed* columns (Columns button), the Map has a *Survey, dispatch & installation* colour, the
Overview's *Progress by block* gives each block's number of piles and its surveyed (red),
dispatched (blue) and installed (green) share (hover a bar for the pile counts), and the
exports *Dispatched*, *Dispatched On*, *Installed*, *Installed On* columns.

**Survey and LIDAR positions**: the exports (*Excel custom*) can include *Survey Easting /
Northing* (where the latest survey point was measured), *LIDAR Easting / Northing* (the LIDAR
point's position; the design position when the LIDAR came without one, e.g. from the master
list's ground column) and *Survey - LIDAR Position (m)* (horizontal distance between the two), to
compare them by hand; the pile table has the same as optional columns.

### Watch folder and Trimble Connect

`tracker-top` can import survey files automatically: in **Settings → Survey import → Watch folder** (or with
`--watch <folder>`), give a folder on the computer. Every 30 s it imports each new CSV/TXT/Excel
file found there or in its subfolders as a field survey, then re-optimises. Files already
imported are skipped; files still being written wait for the next scan; results appear in
Settings and on the Overview.

**A Google Drive folder, online** (same card, *Google Drive folder (online)*): paste the folder's
link and click *Watch this folder*. While the page is open (desktop program or browser version),
it checks the folder every minute, with its subfolders, and imports each new CSV/TXT/Excel file,
and each Google Sheet (read as Excel), as a field survey. Nothing is installed: the page signs in
with Google, as for the shared database on *Google Drive online* (same OAuth client ID; Google
asks to sign in again after an hour and after a reload: *Sign in again*). Files already imported
(same content) are skipped; a file whose content changes is imported again. The watch is kept by
this browser and comes back when the page opens. Imports show as *Google Drive watch* in the
history.

To gather surveys from **Trimble Connect** with no programming, install **Trimble Connect Sync**
(or Trimble Connect for Windows) on the computer running `tracker-top`, sync the project folder
where the surveyors upload their daily reports, and point the watch folder at the local copy.

A direct connection to the Trimble Connect REST API (OAuth sign-in, polling a project folder)
is also possible and would remove the sync client, but needs an application registered with
Trimble; see *Not done yet*.

### Shared database (Google Drive)

One database for the whole team, on any computer, in the desktop program or the browser version,
with no server: each computer keeps its own copy and exchanges it with one file, `tracker-top.db`,
in a shared folder. After every change (and every 30-60 s) a computer reads the shared file if it
changed, then writes its own when it has something new. When two computers changed things at the
same time, their changes are **merged**: imports are never edited, only added or voided, so the
merge is a union (each computer's new imports and voids, the most recent settings, the installers'
export log), followed by a re-optimisation. The only thing that cannot be merged is two different
master pile lists: the page then asks which database to keep, and keeps the other as a copy file in
the folder.

Set it up in **Settings → Database → Shared database** on each computer: give the computer a name (shown as
"saved by"), then choose one of:

- **Folder on this computer** (Edge, Chrome): with
  [Google Drive for desktop](https://www.google.com/drive/download/) installed, choose a folder in
  your Google Drive, e.g. `G:\My Drive\Tracker-top` or a folder of a shared drive. Works the same
  with OneDrive or a network drive. After a reload the browser asks for permission again (one click
  on the cloud icon at the top; choose *Allow on every visit* when the browser offers it).
- **Google Drive online**: nothing to install; sign in with Google and paste the link of the Drive
  folder. This needs a Google "OAuth client ID" for the site's address, created once (below). Google
  asks to sign in again after an hour and after a reload (one click).

The first computer that connects writes its database to the folder; a computer with an empty
database takes the shared one; a computer with its own data merges it. The cloud icon next to the
database name at the top shows the state (*In step*, *Syncing…*, *Changes not in the shared copy
yet*, *Reconnect*, *Conflict*). Google Drive keeps earlier versions of `tracker-top.db` (in Drive:
the file's *Manage versions*). Do not open or edit `tracker-top.db` in the folder directly.

Notes: the desktop program shares while its page is open (watch-folder imports made while it is
closed are shared when the page opens). Each exchange moves the whole file (about 13 MB for the
36,913-pile project), which takes a few seconds on a site connection.

**Creating the Google OAuth client ID** (once, for *Google Drive online*; 10 minutes):

1. In the [Google Cloud console](https://console.cloud.google.com/), create a project (e.g.
   *tracker-top*), with the Google account that will own it.
2. *APIs & Services → Library*: enable the **Google Drive API**.
3. *Google Auth Platform* (formerly *OAuth consent screen*) → *Get started*: app name *tracker-top*,
   your e-mail. Audience **Internal** if your company uses Google Workspace (only its accounts can
   sign in, no review needed); otherwise **External**, and add each user's Google address under
   *Audience → Test users* (up to 100).
4. *Clients → Create client*: type **Web application**; under *Authorized JavaScript origins* add
   the site's address, `https://charles-bn.github.io`, and for the desktop program
   `http://localhost:8770`. No redirect URI is needed.
5. Copy the **Client ID** (`….apps.googleusercontent.com`) and either paste it in *Settings → Database →
   Shared database → OAuth client ID* on each computer, or put it in `crates/top-app/web/config.js`
   (`googleClientId`) so that the page has it for everyone. A client ID is not a secret.

The page asks Google for access to the user's Drive files ("See, edit, create and delete…"),
because it must open the database file written by a colleague. With an *External* app in testing,
Google first shows "Google hasn't verified this app": *Continue*.

### Installers' files

When **every pile of a block** has a field-survey elevation and **every tracker** of it has a
current result (by default also: every tracker compliant or graded), the page writes the block's
Excel file for the installers into the shared folder, in **For installers** (Settings → Outputs →
*Installers' files*: on/off, folder name, columns, the compliance condition).

*Where it is*: `For installers` is created automatically **inside the shared database folder**
(the one chosen in *Settings → Database → Shared database*), next to `tracker-top.db`, when the first block
is complete; nothing else needs linking. Without a shared folder, no file is written (the
Overview says so). Files:
`Block 30 - pile heights rev 1.xlsx`, with a *Piles* sheet (by default: block, tracker, pile ID, pile
type, colour, set-out Easting / Northing, ground Z, ToP, reveal, tracker status, comment) and an
*About* sheet (block, revision, date, number of piles and trackers, how positions and tops were
made). In Google Drive, share just that folder with the installers.

Each block's file is written once, by whichever computer gets there first, and recorded in the
database (the Overview's *Installers' file* column shows *✓ rev 1* and the date). If a pile of the
block is surveyed again and its set-out position or top changes (to the millimetre), the next
revision is written next to it (`rev 2`), and its *About* sheet says which revision it replaces.
Re-optimising with the same results does not create a new revision.

### Custom export

**Export → Excel, custom…** (top right) opens a choice of:

- **columns** of the *Piles* sheet (30, grouped: pile, position, ground, flood, result), in the
  order of the chosen profile;
- **blocks** (piles and trackers of those blocks only);
- **sheets** (*Piles*, *Trackers*, *Imports*, *Settings*) and the format (Excel, or CSV of the
  piles).

A choice of columns and sheets can be saved as a **profile** (*Save as profile…*); profiles are
stored in the database, so they are shared with everyone using it. Two come with every database:
*Full* (everything) and *Installers* (the installers' files' columns).

### Map

The **Map** tab draws every pile in plan (design positions, north up), coloured by:

- **Survey coverage** (default): surveyed / not surveyed yet (LIDAR or design ground) / no elevation;
- **Survey date**: today, last 7 days, last 30 days, earlier, not surveyed;
- **Tracker status**, **Reveal** (around the nominal reveal), **Survey − LIDAR** (blue: survey lower
  than LIDAR, red: higher);
- **Installers' file** by block: sent, complete but not sent yet, not complete;
- **Pile colours** from the master list (one colour per pile type, e.g. RED · SAP-7).
- **Survey, dispatch & installation**: the furthest stage each pile has reached: installed (green),
  dispatched but not installed yet (blue), surveyed but not dispatched yet (red), nothing yet
  (grey). Tick *Piles not surveyed in their type's colour* to show those in their pile type's
  colour instead, washed out so the other colours stand out (remembered in this browser);
- **Off neighbouring rows**, by pile or by tracker (its worst pile): distance of the top from the
  line through the neighbouring rows, in bands (within 2 cm, 2–5, 5–10, over 10 cm); hovering a
  pile says how far above or below (see *Neighbouring rows*).
- **Tube slope (steep trackers)**: each tracker's tube slope, under half the warning slope, up to
  it, and steep (over *Settings → Design limits → Slope warning*);
- **Flood**, by pile (raised above the flood level / flood value but not raised / no flood value)
  or by tracker (has raised piles / has flood values / none);
- **Angle change between spans**: the angle change at each pile against the limit (under half,
  up to 90 %, near the limit, over it);
- **Any value…**: pick any number in the second list (reveal, top, ground in use, survey, LIDAR,
  survey − LIDAR, cut/fill, angle change, set-out shift, survey offset, number of surveys, flood
  value and level, lowest allowed top, off neighbouring rows, or a tracker value: tube slope,
  largest angle change, cut/fill or shift, span check). Signed values are blue below 0 and red
  above; the others go light to dark from lowest to highest. The scale ends leave out the extreme
  2 % so one outlier does not wash out the rest; hovering a pile gives its exact value.

Each **block is outlined**: one line around all its piles, made only of straight segments along
the trackers (north-south) and across them (east-west), 2 m beyond the end piles and half a row
spacing beside the outer rows. Tracker ends within 3 m of each other are squared off into one
straight line, and notches one or two trackers wide are filled, always outwards, so the line
steps only where the trackers really do; a block crossed by an access road gets one line around
both parts. A block in parts side by side with an empty stretch between them (another block, as
block 8 between the two parts of block 9) gets one line per part: a line never crosses another
block. (*Block outlines* turns them off.) The legend gives counts and percentages; click a line to hide
or show it. Drag to move, scroll or
pinch to zoom, choose a block to zoom on it (the others fade), or type a tracker or pile ID. Click
a pile for its details (both ground values, top, reveal, set-out), with links to the Results and
the 3D view. *Save as image* downloads the map as on screen, with its legend (and colour scale), as a PNG drawn at 4 times the screen size (about 4,400 × 3,400 pixels for a full-width map), sharp enough to zoom into or print.

### 3D view

Ground mesh triangulated through the pile ground elevations (coloured by elevation or by
cut/fill), each pile drawn from its ground to its top, each tracker as a line through its pile
tops. Colour piles by tracker status, angle change, reveal, cut/fill, elevation source, flood,
or pile type in the site colours of the master list's Color column (one colour per type);
translucent flood water surface; adjustable vertical exaggeration; filter by block; go to a
tracker; click a pile for its details. Click legend entries to hide or show a category.

### Plots

Three progress plots, one under the other, each with its own block, pace and target choices:
survey (red), dispatch (blue) and installation (green), the colours of the map and of the
Overview's progress bars.

**Survey progress**: the piles with a field-survey elevation over time (each pile counts once, on
its first survey date: the date in the file name, else its date column, else the import day; voided
imports are left out), for all blocks or one, with the piles surveyed per week below and a table.

**Dispatch progress** and **Installation progress**: the piles ticked as dispatched or installed
(Production tab) over time, each counted on the day entered with its tick; unticked piles are
left out. Same curves, weekly bars, provisional finish and table as the survey.

The **provisional curve** (on all three) continues from the last day at the **recent pace**: the piles
surveyed (dispatched, installed) over the last 2, 4 or 8 weeks (or the whole survey) divided by the calendar days of that
period, so weekends, rain and stops count as they did. It gives a provisional finish date; the
shaded **range** uses the slowest and the fastest full week of the period (at least two full weeks
needed). A **target finish** date adds the pace needed to finish on that day, piles per week. The
choices are kept in this browser.

### Options

```
tracker-top [--db file] [--port 8770] [--host 127.0.0.1] [--watch folder]
            [--watch-interval 30] [--threads N] [--no-browser]
```

`--host 0.0.0.0` lets colleagues on the same network open it at `http://<your-computer>:8770/`.
There is no password: use it only on a trusted network.

## Command-line optimiser

```
./target/release/top optimize -i piles.csv -o results.csv [--block 1] [--max-angle 0.70] [--threads N]
./target/release/top optimize -i testdata/sample_block01_synthetic.csv -o /tmp/out.csv
```

Input columns: `Pile Name, Tracker, Easting, Northing, Z LIDAR` (required); `Block, Section, Pile Type` (optional).
Output columns follow the Python script (`NEW_ZG, CF, Optimized ToP, Final Reveal, Max_Angle, Angle_Diff, Comment`)
plus `Status` per tracker: `Compliant`, `Graded` (needs cut/fill), `NonCompliant`, `Skipped` (< 3 piles), `InvalidInput`.
Exit code 3 means some trackers could not be made compliant.

## How the optimisation works

It picks the ToP height of each pile so that the tracker follows the terrain as closely as
possible while keeping

- the angle change between two consecutive spans below the limit (default 0.70 deg; the NX Horizon XTR limit is 0.75 deg),
- the reveal inside its window (default 1.20 to 1.60 m around a 1.45 m nominal),
- cut/fill only where the first two cannot otherwise be met.

Per tracker, a convex QP in the ToP heights `y` and cut/fill `c`:

```
minimise   sum (y_i - c_i - z_i - reveal_nominal)^2 + lambda * sum c_i^2
subject to reveal_min <= y_i - z_i - c_i <= reveal_max,   |c_i| <= max_cut_fill
           |slope_i - slope_{i-1}| <= max_angle (rad)
           y_i >= min_top_i          (piles with a flood value: water level + clearance)
```

The slope-difference constraint is linear in `y` and always at least as strict as the true `atan2` angle
limit (atan is 1-Lipschitz), so results are never optimistic. True angles are recomputed and checked after
every solve. Cut/fill carries a large penalty, which replaces the old iterative +/-0.1 m grading loop.

The solver is a small dense OSQP-style ADMM (`qp.rs`) behind the `QpSolver` trait, so `clarabel` or another
solver can be dropped in. `top-core` has no external dependencies.

## Layout

```
crates/top-core   model, params, QP solver, optimiser, CSV I/O (library, std only)
crates/top-cli    `top` command-line tool (multi-threaded with std::thread::scope)
crates/top-db     master database (SQLite): import, matching, runs, Excel/CSV export
crates/top-db     ...including api.rs, the request handler shared by the desktop and browser versions,
                  sync.rs (shared database: revisions, merge) and blocks.rs (installers' files)
crates/top-app    `tracker-top`: local web server (axum) + web page (web/, built into the exe);
                  web/sync.js moves the shared database to and from the folder or Google Drive
crates/top-web    browser version: the engine compiled to WebAssembly + worker/bridge (www/)
                  3D with three.js r170 and delaunator, bundled in web/vendor (MIT / ISC)
testdata/         small synthetic sample
docs/             how the code works
```

## Verification done

- Shared database, in a real browser (Chromium) with the project master file: the browser version and
  the desktop program sharing one folder (a stand-in for a Google Drive for desktop folder): the
  desktop's empty database takes the shared one; an import on one appears on the other; imports made
  on both at the same time are merged (same 902 surveyed piles and history on both); a different
  master list on a third computer is reported as a conflict and settled by keeping a copy; export
  profiles reach the other computer. The same with Google Drive online against a mock of the Drive
  API (sign-in, folder link, resumable upload of the 13 MB file, folder creation). The real Google
  sign-in and Drive API need the OAuth client ID and have not been tried yet.
- Installers' files on the project master file: block 30 (702 piles, 58 trackers) surveyed in two
  days → `Block 30 - pile heights rev 1.xlsx` written once (Piles sheet: 702 rows with the
  installers' columns; About sheet); one pile re-surveyed 0.35 m higher → `rev 2`, whose About sheet
  names the revision it replaces.
- Centimetre rounding on the project master file (36,913 piles): every top, cut/fill and set-out
  coordinate on a whole centimetre; largest angle change 0.70°, reveals 1.20–1.60 m, no tracker
  non-compliant; largest span-length difference from the rounded set-out 9.95 mm. 300 random
  trackers in the tests: every limit holds after rounding.
- Block outlines on the project master file: 41 blocks (the pile IDs' `PXX` agree with the Block
  column for all 36,913 piles), one line each, only north-south and east-west segments, every pile
  inside its own block's line and no pile of another block inside it (median 16 corners; 104 for
  block 29, which runs diagonally across the site; block 9 in two parts around block 8); the `blocks` layer reads back with GDAL as 41 polygons in EPSG:7856.
- 2D map with the project master file in the desktop program and the browser version: coverage,
  survey date, status, reveal, survey − LIDAR and installers' modes, block zoom, pile details,
  image export; no errors.
- 39 database tests now (11 more: revision tracking, taking / merging / conflicts between copies, a
  desktop file and a browser copy with different page sizes, installers' files and revisions, export
  profiles, custom columns and blocks, average reveal).

- Browser version, in a real browser (Chromium) with the project master file: import and optimisation
  in 2.8 s, survey import, Excel / ArcGIS / CSV / database downloads, data and settings kept after a
  reload, empty database then restore from a downloaded copy; also served from a sub-folder as
  GitHub Pages does.
- 71 automated tests: 30 optimiser (solver on analytic problems, flat/sloped/dipped terrain, randomised
  trackers, parallel == serial, flood minimum raising the window / forcing fill / unreachable,
  set-out: motor pile detection, span lengths, angles at the set-out positions), 2 CLI, 39 database (file formats and header spellings, columns recognised from their values in any
  order, immutability triggers, duplicate files, ID and position matching, offset and jump checks,
  voiding, incremental re-runs, settings changes, flood layer in both modes, set-out, upgrade of a
  version 2 database in place, Excel and GeoPackage exports, the shared request handler, database
  copy and restore, shared database, installers' files, custom export).
- Set-out on the project master file: all 2,792 trackers anchored on their motor pile; an
  independent recheck from the exported Excel file finds every 3D span equal to its design length,
  no motor pile moved, and true angles within 0.70° at the set-out positions.
- GeoPackage export of the project master file read back with GDAL 3.12: `piles` (36,913 Point Z) and
  `trackers` (2,792 LineString Z) in EPSG:7856; the coordinate systems written (GDA2020 and GDA94 / MGA,
  WGS 84 and ETRS89 / UTM, Lambert-93) each read back as their EPSG definition.
- Project master file `Piles_MUS_meanwidth_v1_2910_ZLIDARCF.xlsx` (36,913 piles, 2,792 trackers,
  41 blocks): imported and optimised in 0.8 s on `Z LIDAR_CF`: 2,791 compliant, 1 graded (max cut/fill
  0.03 m). The same piles on raw `Z LIDAR`: 64 graded (max 0.68 m), consistent with `Z LIDAR_CF`
  containing the planned earthworks. With a synthetic flood plane over the lowest area (472 piles, up
  to 2.2 m deep): 57 trackers re-optimised in 0.17 s, 22 piles raised, 14 trackers graded (fill up to
  0.60 m = 2.20 - 1.60), no top below its flood minimum.
- Optimiser, full run on 36,913 piles / 2,792 trackers (synthetic terrain over real geometry): 0.2 s on
  2 cores; independent recheck of angles, reveal and cut/fill in Python found 0 violations. Against SciPy
  SLSQP on 150 trackers needing no grading: ToP heights agree to a median of 0.05 mm, max 0.22 mm.
- Application, end to end on the sample (master list, headerless survey export, French `;`-CSV survey via
  the watch folder, LIDAR, voiding) and at 37,083 piles / 2,914 trackers: master import 0.24 s, LIDAR import
  + optimisation of every tracker 0.56 s, page data 0.3 s, Excel export 1.2 s, 3D view ready in < 1 s
  (4 cores, headless browser).

## Not done yet

- Direct Trimble Connect API connection (use Trimble Connect Sync + the watch folder meanwhile).
- Pile-type logic (`pile_name` in the Python script: HMP-31/SMP-31 above 6 % ground slope, minimum embedment).
- Piles already installed: hold their measured ToP fixed when re-optimising a tracker.
- Validation on real survey reports and real flood values (none available yet).
- Browser version tested in Chromium (desktop Edge/Chrome); not yet on Firefox or Safari.
- Comparing as-built pile positions (survey after piling) with the set-out positions.
- Direct update of an ArcGIS Online layer (needs an ArcGIS credential).
- Databases made by the 0.2.0 preview (schema 1) are refused: start a new one and import the master
  list again. Databases of versions 0.3 to 0.5 (schemas 2 and 3) are upgraded in place; an older
  program refuses a database once a 0.6 program has opened it (schema 4), so update every computer
  that shares a database. A database with heights on the torque tube (ATI, see *Tracker
  technologies*) is marked schema 5: programs older than 0.7 refuse it (they would put every pile
  top on the tube); other databases stay schema 4. A database whose master list was amended is
  marked schema 6 (see *Amending the master list*): programs older than 0.8 refuse it.
- Real Google sign-in / Drive API (needs the OAuth client ID, see *Shared database*).

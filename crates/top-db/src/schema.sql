-- Master pile database.
--
-- piles        the immutable core: one row per pile of the original pile list.
--              Rows can be added (a later master list with new piles) but never
--              changed or deleted; triggers enforce it.
-- imports      every file ever ingested (master list, field survey, LIDAR).
--              Append-only, except that a survey/LIDAR import can be voided once.
-- elevations   ground elevations read from survey / LIDAR files. Append-only.
-- flood_values flood value per pile (depth above ground or water elevation,
--              see the flood_mode setting). Append-only.
-- runs         optimisation runs; run_trackers / run_piles hold their results.
--              Append-only. The current result of a tracker is its latest run.
-- block_exports files sent to the installers, one row per block and revision.
--              Append-only.
-- pile_design  design data the master list gives per pile: the design height of
--              the line above the ground (an ATI layout's row TTH), description,
--              part number. Written with the piles and, like them, never changed.
-- pile_status  dispatch and installation ticks of piles, one row per change,
--              with the day it happened on site (on_date); a pile's state is
--              its latest row of each kind. Append-only.
-- block_issues  "issued to installers" ticks and unticks, one row per change;
--              a block's state is its latest row. Append-only.
-- amendments   corrections of the master list (see amend.rs): pile type,
--              colour, tracker type, description or part number of existing
--              piles. One row per amendment file, voidable once; the core
--              rows above are never changed, the amendments are applied on
--              top of them when piles are read.
-- pile_amendments one row per pile and field an amendment changes, with the
--              value before and after. Append-only.
--
-- meta 'revision' changes, through the triggers at the end, whenever anything
-- another computer should receive changes. Copies of the database on several
-- computers compare it to tell whether they are in step (see sync.rs).

CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS imports (
    import_id     INTEGER PRIMARY KEY,
    kind          TEXT NOT NULL CHECK (kind IN ('master', 'survey', 'lidar', 'flood')),
    file_name     TEXT NOT NULL,
    sha256        TEXT NOT NULL,
    imported_at   TEXT NOT NULL,
    survey_date   TEXT,
    origin        TEXT NOT NULL,
    rows_total    INTEGER NOT NULL,
    rows_used     INTEGER NOT NULL,
    rows_rejected INTEGER NOT NULL,
    report        TEXT NOT NULL,
    voided_at     TEXT,
    void_reason   TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS imports_unique_file
    ON imports (kind, sha256) WHERE voided_at IS NULL;

CREATE TRIGGER IF NOT EXISTS imports_no_delete BEFORE DELETE ON imports
BEGIN
    SELECT RAISE(ABORT, 'imports are permanent; void them instead');
END;

CREATE TRIGGER IF NOT EXISTS imports_void_only BEFORE UPDATE ON imports
WHEN OLD.voided_at IS NOT NULL
  OR NEW.voided_at IS NULL
  OR OLD.kind = 'master'
  OR NEW.import_id IS NOT OLD.import_id
  OR NEW.kind IS NOT OLD.kind
  OR NEW.file_name IS NOT OLD.file_name
  OR NEW.sha256 IS NOT OLD.sha256
  OR NEW.imported_at IS NOT OLD.imported_at
  OR NEW.survey_date IS NOT OLD.survey_date
  OR NEW.origin IS NOT OLD.origin
  OR NEW.rows_total IS NOT OLD.rows_total
  OR NEW.rows_used IS NOT OLD.rows_used
  OR NEW.rows_rejected IS NOT OLD.rows_rejected
  OR NEW.report IS NOT OLD.report
BEGIN
    SELECT RAISE(ABORT, 'an import can only be voided, once, and master imports never');
END;

CREATE TABLE IF NOT EXISTS piles (
    pile_id   TEXT PRIMARY KEY,
    tracker   TEXT NOT NULL,
    block     TEXT NOT NULL DEFAULT '',
    section   TEXT NOT NULL DEFAULT '',
    easting   REAL NOT NULL,
    northing  REAL NOT NULL,
    pile_type TEXT NOT NULL DEFAULT '',
    color     TEXT NOT NULL DEFAULT '',
    tracker_type TEXT NOT NULL DEFAULT '',
    import_id INTEGER NOT NULL REFERENCES imports (import_id)
);
CREATE INDEX IF NOT EXISTS piles_tracker ON piles (tracker);

CREATE TRIGGER IF NOT EXISTS piles_immutable_update BEFORE UPDATE ON piles
BEGIN
    SELECT RAISE(ABORT, 'the master pile list is immutable');
END;
CREATE TRIGGER IF NOT EXISTS piles_immutable_delete BEFORE DELETE ON piles
BEGIN
    SELECT RAISE(ABORT, 'the master pile list is immutable');
END;

CREATE TABLE IF NOT EXISTS elevations (
    import_id  INTEGER NOT NULL REFERENCES imports (import_id),
    pile_id    TEXT NOT NULL REFERENCES piles (pile_id),
    z          REAL NOT NULL,
    easting    REAL,
    northing   REAL,
    offset_m   REAL,
    matched_by TEXT NOT NULL CHECK (matched_by IN ('id', 'position')),
    code       TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (import_id, pile_id)
);
CREATE INDEX IF NOT EXISTS elevations_pile ON elevations (pile_id);

CREATE TRIGGER IF NOT EXISTS elevations_no_update BEFORE UPDATE ON elevations
BEGIN
    SELECT RAISE(ABORT, 'elevations are append-only');
END;
CREATE TRIGGER IF NOT EXISTS elevations_no_delete BEFORE DELETE ON elevations
BEGIN
    SELECT RAISE(ABORT, 'elevations are append-only');
END;

CREATE TABLE IF NOT EXISTS flood_values (
    import_id  INTEGER NOT NULL REFERENCES imports (import_id),
    pile_id    TEXT NOT NULL REFERENCES piles (pile_id),
    value      REAL NOT NULL,
    matched_by TEXT NOT NULL CHECK (matched_by IN ('id', 'position')),
    PRIMARY KEY (import_id, pile_id)
);
CREATE INDEX IF NOT EXISTS flood_values_pile ON flood_values (pile_id);

CREATE TRIGGER IF NOT EXISTS flood_values_no_update BEFORE UPDATE ON flood_values
BEGIN
    SELECT RAISE(ABORT, 'flood values are append-only');
END;
CREATE TRIGGER IF NOT EXISTS flood_values_no_delete BEFORE DELETE ON flood_values
BEGIN
    SELECT RAISE(ABORT, 'flood values are append-only');
END;

CREATE TABLE IF NOT EXISTS runs (
    run_id          INTEGER PRIMARY KEY,
    created_at      TEXT NOT NULL,
    params          TEXT NOT NULL,
    trigger         TEXT NOT NULL,
    trackers_run    INTEGER NOT NULL,
    duration_ms     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS run_trackers (
    run_id        INTEGER NOT NULL REFERENCES runs (run_id),
    tracker       TEXT NOT NULL,
    status        TEXT NOT NULL,
    input_sig     TEXT NOT NULL,
    n_survey      INTEGER NOT NULL,
    n_lidar       INTEGER NOT NULL,
    max_angle_deg REAL NOT NULL,
    max_cut_fill  REAL NOT NULL,
    max_shift     REAL,
    span_error    REAL,
    anchor_pile   TEXT,
    anchor_motor  INTEGER,
    PRIMARY KEY (run_id, tracker)
);
CREATE INDEX IF NOT EXISTS run_trackers_tracker ON run_trackers (tracker, run_id);

CREATE TABLE IF NOT EXISTS run_piles (
    run_id         INTEGER NOT NULL REFERENCES runs (run_id),
    pile_id        TEXT NOT NULL REFERENCES piles (pile_id),
    z_ground       REAL NOT NULL,
    z_import_id    INTEGER NOT NULL REFERENCES imports (import_id),
    new_ground     REAL NOT NULL,
    cut_fill       REAL NOT NULL,
    top            REAL NOT NULL,
    reveal         REAL NOT NULL,
    angle_diff_deg REAL NOT NULL,
    outlier        INTEGER NOT NULL,
    min_top        REAL,
    min_top_active INTEGER NOT NULL DEFAULT 0,
    set_e          REAL,
    set_n          REAL,
    shift          REAL,
    -- Height of the line the optimiser worked on (the torque tube when pile
    -- types sit at different depths below it; else NULL = top).
    line           REAL,
    PRIMARY KEY (run_id, pile_id)
);

CREATE TRIGGER IF NOT EXISTS runs_no_update BEFORE UPDATE ON runs
BEGIN SELECT RAISE(ABORT, 'optimisation runs are append-only'); END;
CREATE TRIGGER IF NOT EXISTS runs_no_delete BEFORE DELETE ON runs
BEGIN SELECT RAISE(ABORT, 'optimisation runs are append-only'); END;
CREATE TRIGGER IF NOT EXISTS run_trackers_no_update BEFORE UPDATE ON run_trackers
BEGIN SELECT RAISE(ABORT, 'optimisation runs are append-only'); END;
CREATE TRIGGER IF NOT EXISTS run_trackers_no_delete BEFORE DELETE ON run_trackers
BEGIN SELECT RAISE(ABORT, 'optimisation runs are append-only'); END;
CREATE TRIGGER IF NOT EXISTS run_piles_no_update BEFORE UPDATE ON run_piles
BEGIN SELECT RAISE(ABORT, 'optimisation runs are append-only'); END;
CREATE TRIGGER IF NOT EXISTS run_piles_no_delete BEFORE DELETE ON run_piles
BEGIN SELECT RAISE(ABORT, 'optimisation runs are append-only'); END;

CREATE TABLE IF NOT EXISTS block_exports (
    export_id   INTEGER PRIMARY KEY,
    block       TEXT NOT NULL,
    revision    INTEGER NOT NULL,
    content_sha TEXT NOT NULL,
    file_name   TEXT NOT NULL,
    exported_at TEXT NOT NULL,
    exported_by TEXT NOT NULL,
    piles       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS block_exports_block ON block_exports (block, revision);

CREATE TRIGGER IF NOT EXISTS block_exports_no_update BEFORE UPDATE ON block_exports
BEGIN SELECT RAISE(ABORT, 'the installer export log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS block_exports_no_delete BEFORE DELETE ON block_exports
BEGIN SELECT RAISE(ABORT, 'the installer export log is append-only'); END;

CREATE TABLE IF NOT EXISTS pile_design (
    pile_id     TEXT PRIMARY KEY REFERENCES piles (pile_id),
    nominal     REAL,
    description TEXT NOT NULL DEFAULT '',
    part_number TEXT NOT NULL DEFAULT '',
    import_id   INTEGER NOT NULL REFERENCES imports (import_id)
);
CREATE TRIGGER IF NOT EXISTS pile_design_no_update BEFORE UPDATE ON pile_design
BEGIN SELECT RAISE(ABORT, 'the master pile list is immutable'); END;
CREATE TRIGGER IF NOT EXISTS pile_design_no_delete BEFORE DELETE ON pile_design
BEGIN SELECT RAISE(ABORT, 'the master pile list is immutable'); END;

CREATE TABLE IF NOT EXISTS pile_status (
    event_id INTEGER PRIMARY KEY,
    uid      TEXT NOT NULL UNIQUE,
    pile_id  TEXT NOT NULL,
    kind     TEXT NOT NULL CHECK (kind IN ('dispatched', 'installed')),
    value    INTEGER NOT NULL,
    at       TEXT NOT NULL,
    by       TEXT NOT NULL,
    -- Day it happened on site (YYYY-MM-DD), as entered; NULL: the day of `at`.
    on_date  TEXT
);
CREATE INDEX IF NOT EXISTS pile_status_pile ON pile_status (pile_id, kind, at);
CREATE TRIGGER IF NOT EXISTS pile_status_no_update BEFORE UPDATE ON pile_status
BEGIN SELECT RAISE(ABORT, 'the pile status log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS pile_status_no_delete BEFORE DELETE ON pile_status
BEGIN SELECT RAISE(ABORT, 'the pile status log is append-only'); END;

CREATE TABLE IF NOT EXISTS block_issues (
    event_id INTEGER PRIMARY KEY,
    uid      TEXT NOT NULL UNIQUE,
    block    TEXT NOT NULL,
    issued   INTEGER NOT NULL,
    at       TEXT NOT NULL,
    by       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS block_issues_block ON block_issues (block, at);

CREATE TRIGGER IF NOT EXISTS block_issues_no_update BEFORE UPDATE ON block_issues
BEGIN SELECT RAISE(ABORT, 'the issued-to-installers log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS block_issues_no_delete BEFORE DELETE ON block_issues
BEGIN SELECT RAISE(ABORT, 'the issued-to-installers log is append-only'); END;

CREATE TABLE IF NOT EXISTS amendments (
    amend_id    INTEGER PRIMARY KEY,
    uid         TEXT NOT NULL UNIQUE,
    file_name   TEXT NOT NULL,
    sha256      TEXT NOT NULL,
    amended_at  TEXT NOT NULL,
    by          TEXT NOT NULL,
    reason      TEXT NOT NULL,
    report      TEXT NOT NULL,
    voided_at   TEXT,
    void_reason TEXT
);
CREATE TRIGGER IF NOT EXISTS amendments_no_delete BEFORE DELETE ON amendments
BEGIN SELECT RAISE(ABORT, 'amendments are permanent; void them instead'); END;
CREATE TRIGGER IF NOT EXISTS amendments_void_only BEFORE UPDATE ON amendments
WHEN OLD.voided_at IS NOT NULL
  OR NEW.voided_at IS NULL
  OR NEW.amend_id IS NOT OLD.amend_id
  OR NEW.uid IS NOT OLD.uid
  OR NEW.file_name IS NOT OLD.file_name
  OR NEW.sha256 IS NOT OLD.sha256
  OR NEW.amended_at IS NOT OLD.amended_at
  OR NEW.by IS NOT OLD.by
  OR NEW.reason IS NOT OLD.reason
  OR NEW.report IS NOT OLD.report
BEGIN SELECT RAISE(ABORT, 'an amendment can only be voided, once'); END;

CREATE TABLE IF NOT EXISTS pile_amendments (
    amend_uid TEXT NOT NULL REFERENCES amendments (uid),
    pile_id   TEXT NOT NULL REFERENCES piles (pile_id),
    field     TEXT NOT NULL CHECK (field IN ('pile_type', 'color', 'tracker_type', 'description', 'part_number')),
    old_value TEXT NOT NULL,
    new_value TEXT NOT NULL,
    PRIMARY KEY (amend_uid, pile_id, field)
);
CREATE INDEX IF NOT EXISTS pile_amendments_pile ON pile_amendments (pile_id);
CREATE TRIGGER IF NOT EXISTS pile_amendments_no_update BEFORE UPDATE ON pile_amendments
BEGIN SELECT RAISE(ABORT, 'amendments are append-only'); END;
CREATE TRIGGER IF NOT EXISTS pile_amendments_no_delete BEFORE DELETE ON pile_amendments
BEGIN SELECT RAISE(ABORT, 'amendments are append-only'); END;

-- A new revision for every change worth sharing. Settings of this computer
-- only (watch folder, sync state) do not count. (A plain UPDATE: SQLite applies
-- the conflict rule of the statement that fires a trigger to the trigger's own
-- statements, so INSERT OR REPLACE would fail under an upsert.)
CREATE TRIGGER IF NOT EXISTS revision_import AFTER INSERT ON imports
BEGIN UPDATE meta SET value = lower(hex(randomblob(8))) WHERE key = 'revision'; END;
CREATE TRIGGER IF NOT EXISTS revision_void AFTER UPDATE ON imports
BEGIN UPDATE meta SET value = lower(hex(randomblob(8))) WHERE key = 'revision'; END;
CREATE TRIGGER IF NOT EXISTS revision_run AFTER INSERT ON runs
BEGIN UPDATE meta SET value = lower(hex(randomblob(8))) WHERE key = 'revision'; END;
CREATE TRIGGER IF NOT EXISTS revision_block_export AFTER INSERT ON block_exports
BEGIN UPDATE meta SET value = lower(hex(randomblob(8))) WHERE key = 'revision'; END;
CREATE TRIGGER IF NOT EXISTS revision_pile_status AFTER INSERT ON pile_status
BEGIN UPDATE meta SET value = lower(hex(randomblob(8))) WHERE key = 'revision'; END;
CREATE TRIGGER IF NOT EXISTS revision_block_issue AFTER INSERT ON block_issues
BEGIN UPDATE meta SET value = lower(hex(randomblob(8))) WHERE key = 'revision'; END;
CREATE TRIGGER IF NOT EXISTS revision_amendment AFTER INSERT ON amendments
BEGIN UPDATE meta SET value = lower(hex(randomblob(8))) WHERE key = 'revision'; END;
CREATE TRIGGER IF NOT EXISTS revision_amendment_void AFTER UPDATE ON amendments
BEGIN UPDATE meta SET value = lower(hex(randomblob(8))) WHERE key = 'revision'; END;
CREATE TRIGGER IF NOT EXISTS revision_settings_insert AFTER INSERT ON meta
WHEN NEW.key IN ('settings', 'export_profiles')
BEGIN UPDATE meta SET value = lower(hex(randomblob(8))) WHERE key = 'revision'; END;
CREATE TRIGGER IF NOT EXISTS revision_settings_update AFTER UPDATE ON meta
WHEN NEW.key IN ('settings', 'export_profiles')
BEGIN UPDATE meta SET value = lower(hex(randomblob(8))) WHERE key = 'revision'; END;

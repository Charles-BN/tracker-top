//! Amendments of the master list.
//!
//! The master pile list is the immutable core of the database: its rows are
//! never changed (triggers in schema.sql). Some of its data can still turn out
//! wrong on site (a few hundred piles change type, say). An amendment corrects
//! it without rebuilding the database:
//!
//! * a file with the pile ID and the corrected columns: **pile type, colour,
//!   tracker type, description, part number**. Only the columns in the file
//!   are compared, an empty cell changes nothing, and the file may hold only
//!   the piles that change;
//! * what places a pile stays locked: a file whose tracker, block, section,
//!   Easting or Northing differs from the master list, or with a pile the
//!   master list does not have, is refused whole;
//! * it is previewed first (what changes, from what to what, on how many
//!   piles), then applied with a reason. Every change is kept with the value
//!   before and after (`pile_amendments`), the core rows are untouched, and
//!   the amendments in use are applied on top of them whenever piles are read;
//! * it can be voided, once: the values before it come back. Trackers whose
//!   pile types or descriptions change are re-optimised;
//! * the database is marked as schema 6 once amended, so that an older
//!   program, which would use the original values, refuses to open it.
//!
//! Amendments travel to the other computers of a shared database like the
//! other logs: a union by `uid`, voids carried over (sync.rs).

use crate::report::{ImportReport, Level};
use crate::store::{MasterPile, Result, SCHEMA_AMEND, Store, db, line_no, now, sha256_hex};
use crate::table::{Col, parse_num, read_table};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use top_core::normalize_block;

/// The fields an amendment can change: (column in the file, name in the
/// database, label).
pub const FIELDS: [(Col, &str, &str); 5] = [
    (Col::PileType, "pile_type", "Pile type"),
    (Col::Color, "color", "Colour"),
    (Col::TrackerType, "tracker_type", "Tracker type"),
    (Col::Description, "description", "Description"),
    (Col::PartNumber, "part_number", "Part number"),
];

fn field_mut<'a>(p: &'a mut MasterPile, field: &str) -> Option<&'a mut String> {
    Some(match field {
        "pile_type" => &mut p.pile_type,
        "color" => &mut p.color,
        "tracker_type" => &mut p.tracker_type,
        "description" => &mut p.description,
        "part_number" => &mut p.part_number,
        _ => return None,
    })
}

fn field_of<'a>(p: &'a MasterPile, field: &str) -> &'a str {
    match field {
        "pile_type" => &p.pile_type,
        "color" => &p.color,
        "tracker_type" => &p.tracker_type,
        "description" => &p.description,
        "part_number" => &p.part_number,
        _ => "",
    }
}

fn label_of(field: &str) -> &'static str {
    FIELDS
        .iter()
        .find(|f| f.1 == field)
        .map(|f| f.2)
        .unwrap_or("?")
}

/// The piles changed from one value to another, for one field.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ChangeGroup {
    pub field: String,
    pub label: String,
    pub from: String,
    pub to: String,
    pub piles: usize,
    /// Some of the piles (pile IDs).
    pub examples: Vec<String>,
}

/// What an amendment file changes (preview), or changed (stored with it).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AmendReport {
    /// Findings, columns, rows; `accepted` once applied.
    pub report: ImportReport,
    pub changes: Vec<ChangeGroup>,
    /// Piles with at least one change, and their trackers.
    pub piles_changed: usize,
    pub trackers_changed: usize,
    /// Trackers whose pile type or description changes: re-optimised.
    pub trackers_reoptimised: usize,
    /// True when the file can be applied (no errors, something to change).
    pub can_apply: bool,
}

/// One amendment of the history.
#[derive(Clone, Debug, Serialize)]
pub struct AmendmentRow {
    pub amend_id: i64,
    pub file_name: String,
    pub amended_at: String,
    pub by: String,
    pub reason: String,
    pub piles_changed: usize,
    pub voided_at: Option<String>,
    pub void_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<AmendReport>,
}

/// One change of one pile (to write).
struct Change {
    pile_id: String,
    field: &'static str,
    old: String,
    new: String,
}

const MAX_EXAMPLES: usize = 40;

impl Store {
    /// Apply the amendments in use to piles read from the core, oldest first.
    pub(crate) fn apply_amendments(&self, piles: &mut [MasterPile]) -> Result<()> {
        let mut st = self
            .conn
            .prepare(
                "SELECT pa.pile_id, pa.field, pa.new_value
                 FROM pile_amendments pa JOIN amendments a ON a.uid = pa.amend_uid
                 WHERE a.voided_at IS NULL
                 ORDER BY a.amended_at, a.amend_id",
            )
            .map_err(db)?;
        let rows = st
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(db)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(db)?;
        if rows.is_empty() {
            return Ok(());
        }
        let index: HashMap<String, usize> = piles
            .iter()
            .enumerate()
            .map(|(i, p)| (p.pile_id.clone(), i))
            .collect();
        for (id, field, value) in rows {
            let Some(&i) = index.get(&id) else { continue };
            let p = &mut piles[i];
            if let Some(slot) = field_mut(p, &field)
                && *slot != value
            {
                *slot = value;
                if field == "pile_type" || field == "description" {
                    p.amended = true;
                }
            }
        }
        Ok(())
    }

    /// What an amendment file would change, without changing anything.
    pub fn amend_preview(&self, file_name: &str, bytes: &[u8]) -> Result<AmendReport> {
        Ok(self.amend_check(file_name, bytes)?.0)
    }

    fn amend_check(&self, file_name: &str, bytes: &[u8]) -> Result<(AmendReport, Vec<Change>)> {
        let mut rep = ImportReport::new("amend", file_name);
        let mut out = AmendReport {
            report: ImportReport::default(),
            changes: Vec::new(),
            piles_changed: 0,
            trackers_changed: 0,
            trackers_reoptimised: 0,
            can_apply: false,
        };
        let done = |mut rep: ImportReport, mut out: AmendReport| {
            rep.sort();
            out.report = rep;
            Ok((out, Vec::new()))
        };
        let sha = sha256_hex(bytes);
        if let Some((id, at)) = self
            .conn
            .query_row(
                "SELECT amend_id, amended_at FROM amendments WHERE sha256 = ?1 AND voided_at IS NULL",
                [&sha],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()
            .map_err(db)?
        {
            rep.error(&format!(
                "This file was already applied on {at} (amendment #{id}). Void that amendment first to apply it again."
            ));
            return done(rep, out);
        }
        let piles = self.master_piles()?;
        if piles.is_empty() {
            rep.error("There is no master list to amend yet: import the master pile list first.");
            return done(rep, out);
        }
        let table = match read_table(file_name, bytes) {
            Ok(t) => t,
            Err(e) => {
                rep.error(&e);
                return done(rep, out);
            }
        };
        rep.rows_total = table.rows.len();
        if table.rows.is_empty() {
            rep.error("The file contains no data rows.");
            return done(rep, out);
        }
        let c_id = table.find(Col::PileId);
        let locked: Vec<(Col, Option<usize>)> = [
            Col::Tracker,
            Col::Block,
            Col::Section,
            Col::Easting,
            Col::Northing,
        ]
        .into_iter()
        .map(|c| (c, table.find(c)))
        .collect();
        let fields: Vec<(&'static str, usize)> = FIELDS
            .iter()
            .filter_map(|(c, name, _)| table.find(*c).map(|i| (*name, i)))
            .collect();
        for (c, i) in locked
            .iter()
            .copied()
            .chain(FIELDS.iter().map(|(c, _, _)| (*c, table.find(*c))))
            .chain([(Col::PileId, c_id)])
        {
            if let Some(i) = i {
                rep.columns
                    .insert(c.label().into(), table.headers[i].clone());
            }
        }
        let Some(c_id) = c_id else {
            rep.error(&format!(
                "No pile ID column found. Headers in the file: {}.",
                table.headers.join(", ")
            ));
            return done(rep, out);
        };
        if fields.is_empty() {
            rep.error(&format!(
                "No column to amend: the file needs a pile type, colour, tracker type, description or part number column. Headers in the file: {}.",
                table.headers.join(", ")
            ));
            return done(rep, out);
        }

        let by_id: HashMap<&str, &MasterPile> =
            piles.iter().map(|p| (p.pile_id.as_str(), p)).collect();
        let mut seen: HashSet<&str> = HashSet::new();
        let mut changes: Vec<Change> = Vec::new();
        let mut empty: BTreeMap<&str, usize> = BTreeMap::new();
        let mut same = 0usize;
        for (r, row) in table.rows.iter().enumerate() {
            let ln = line_no(&table, r);
            let id = table.cell(row, Some(c_id));
            if id.is_empty() {
                rep.add(Level::Error, "Pile ID is empty", format!("line {ln}"));
                continue;
            }
            let Some(p) = by_id.get(id).copied() else {
                rep.add(
                    Level::Error,
                    "Pile not in the master list (an amendment only corrects existing piles; import new piles as a master list)",
                    format!("line {ln}: {id}"),
                );
                continue;
            };
            if !seen.insert(p.pile_id.as_str()) {
                rep.add(
                    Level::Error,
                    "Pile ID appears more than once",
                    format!("line {ln}: {id}"),
                );
                continue;
            }
            // What places the pile cannot change.
            for &(col, idx) in &locked {
                let Some(i) = idx else { continue };
                let cell = table.cell(row, Some(i));
                if cell.is_empty() {
                    continue;
                }
                let (differs, was) = match col {
                    Col::Easting | Col::Northing => {
                        let v = if col == Col::Easting {
                            p.easting
                        } else {
                            p.northing
                        };
                        (
                            parse_num(cell).is_none_or(|x| (x - v).abs() >= 0.001),
                            format!("{v:.3}"),
                        )
                    }
                    Col::Block => (normalize_block(cell) != p.block, p.block.clone()),
                    Col::Tracker => (cell != p.tracker, p.tracker.clone()),
                    _ => (cell != p.section, p.section.clone()),
                };
                if differs {
                    rep.add(
                        Level::Error,
                        &format!(
                            "{} differs from the master list ({} cannot be amended: only pile type, colour, tracker type, description and part number can)",
                            col.label(),
                            col.label().to_lowercase()
                        ),
                        format!("line {ln}: {id}: {was} in the master list, {cell} in the file"),
                    );
                }
            }
            let mut changed = false;
            for &(field, i) in &fields {
                let new = table.cell(row, Some(i));
                if new.is_empty() {
                    *empty.entry(field).or_default() += 1;
                    continue;
                }
                let old = field_of(p, field);
                if old != new {
                    changes.push(Change {
                        pile_id: p.pile_id.clone(),
                        field,
                        old: old.to_string(),
                        new: new.to_string(),
                    });
                    changed = true;
                }
            }
            if !changed {
                same += 1;
            }
        }
        rep.rows_used = seen.len();
        rep.rows_rejected = rep.rows_total - seen.len();
        if rep.has_errors() {
            rep.add(
                Level::Error,
                "Nothing was changed: fix the rows above and try again.",
                "",
            );
            return done(rep, out);
        }
        for (field, n) in &empty {
            rep.add(
                Level::Info,
                &format!(
                    "{n} piles have an empty {}: left as they are.",
                    label_of(field).to_lowercase()
                ),
                "",
            );
        }
        if same > 0 {
            rep.add(
                Level::Info,
                &format!(
                    "{same} piles of the file already have these values: nothing changes for them."
                ),
                "",
            );
        }
        if changes.is_empty() {
            rep.error("Nothing to change: every pile of the file already has these values.");
            return done(rep, out);
        }

        // Grouped by field and by change, the largest first.
        let mut groups: BTreeMap<(&str, &str, &str), Vec<&str>> = BTreeMap::new();
        for c in &changes {
            groups
                .entry((c.field, c.old.as_str(), c.new.as_str()))
                .or_default()
                .push(c.pile_id.as_str());
        }
        let order = |f: &str| FIELDS.iter().position(|x| x.1 == f).unwrap_or(9);
        let mut list: Vec<ChangeGroup> = groups
            .into_iter()
            .map(|((field, from, to), ids)| ChangeGroup {
                field: field.to_string(),
                label: label_of(field).to_string(),
                from: from.to_string(),
                to: to.to_string(),
                piles: ids.len(),
                examples: ids
                    .iter()
                    .take(MAX_EXAMPLES)
                    .map(|s| s.to_string())
                    .collect(),
            })
            .collect();
        list.sort_by(|a, b| {
            order(&a.field)
                .cmp(&order(&b.field))
                .then(b.piles.cmp(&a.piles))
        });
        let tracker_of: HashMap<&str, &str> = piles
            .iter()
            .map(|p| (p.pile_id.as_str(), p.tracker.as_str()))
            .collect();
        let changed_piles: HashSet<&str> = changes.iter().map(|c| c.pile_id.as_str()).collect();
        let trackers: HashSet<&str> = changed_piles.iter().map(|id| tracker_of[id]).collect();
        let reopt: HashSet<&str> = changes
            .iter()
            .filter(|c| c.field == "pile_type" || c.field == "description")
            .map(|c| tracker_of[c.pile_id.as_str()])
            .collect();
        out.piles_changed = changed_piles.len();
        out.trackers_changed = trackers.len();
        out.trackers_reoptimised = reopt.len();
        out.changes = list;
        out.can_apply = true;
        rep.sort();
        out.report = rep;
        Ok((out, changes))
    }

    /// Check the file again and record its changes. `Ok` with
    /// `report.accepted == false` when it cannot be applied (see the findings).
    pub fn amend_apply(
        &mut self,
        file_name: &str,
        bytes: &[u8],
        reason: &str,
        by: &str,
    ) -> Result<AmendReport> {
        let reason = reason.trim();
        if reason.is_empty() {
            return Err("give a reason for the amendment (kept with it)".into());
        }
        let (mut out, changes) = self.amend_check(file_name, bytes)?;
        if !out.can_apply {
            return Ok(out);
        }
        let uid = crate::sync::new_revision();
        let at = now();
        out.report.accepted = true;
        let report = serde_json::to_string(&out).expect("report serialises");
        let tx = self.conn.transaction().map_err(db)?;
        tx.execute(
            "INSERT INTO amendments (uid, file_name, sha256, amended_at, by, reason, report)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                uid,
                file_name,
                sha256_hex(bytes),
                at,
                by.trim(),
                reason,
                report
            ],
        )
        .map_err(db)?;
        let id = tx.last_insert_rowid();
        {
            let mut st = tx
                .prepare(
                    "INSERT INTO pile_amendments (amend_uid, pile_id, field, old_value, new_value)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                )
                .map_err(db)?;
            for c in &changes {
                st.execute(params![uid, c.pile_id, c.field, c.old, c.new])
                    .map_err(db)?;
            }
        }
        tx.commit().map_err(db)?;
        out.report.import_id = Some(id);
        self.set_meta("schema_version", SCHEMA_AMEND)?;
        Ok(out)
    }

    /// The amendments, newest first.
    pub fn amendments(&self) -> Result<Vec<AmendmentRow>> {
        self.amendment_rows(None)
    }

    pub fn amendment_detail(&self, id: i64) -> Result<Option<AmendmentRow>> {
        Ok(self.amendment_rows(Some(id))?.into_iter().next())
    }

    fn amendment_rows(&self, id: Option<i64>) -> Result<Vec<AmendmentRow>> {
        let mut st = self
            .conn
            .prepare(
                "SELECT a.amend_id, a.file_name, a.amended_at, a.by, a.reason, a.voided_at, a.void_reason, a.report,
                        (SELECT COUNT(DISTINCT pile_id) FROM pile_amendments pa WHERE pa.amend_uid = a.uid)
                 FROM amendments a WHERE ?1 IS NULL OR a.amend_id = ?1
                 ORDER BY a.amended_at DESC, a.amend_id DESC",
            )
            .map_err(db)?;
        st.query_map([id], |r| {
            let report: String = r.get(7)?;
            Ok(AmendmentRow {
                amend_id: r.get(0)?,
                file_name: r.get(1)?,
                amended_at: r.get(2)?,
                by: r.get(3)?,
                reason: r.get(4)?,
                voided_at: r.get(5)?,
                void_reason: r.get(6)?,
                piles_changed: r.get::<_, i64>(8)? as usize,
                detail: if id.is_some() {
                    serde_json::from_str::<AmendReport>(&report)
                        .ok()
                        .map(|mut d| {
                            d.report.import_id = r.get(0).ok();
                            d
                        })
                } else {
                    None
                },
            })
        })
        .map_err(db)?
        .collect::<rusqlite::Result<_>>()
        .map_err(db)
    }

    /// Void an amendment: the values before it come back.
    pub fn void_amendment(&mut self, id: i64, reason: &str) -> Result<()> {
        let reason = reason.trim();
        if reason.is_empty() {
            return Err("give a reason for voiding the amendment".into());
        }
        let n = self
            .conn
            .execute(
                "UPDATE amendments SET voided_at = ?1, void_reason = ?2 WHERE amend_id = ?3 AND voided_at IS NULL",
                params![now(), reason, id],
            )
            .map_err(db)?;
        if n == 0 {
            return Err(format!("amendment #{id} does not exist or is already void"));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync::tests::{master, survey};

    const ALL: [(&str, f64); 9] = [
        ("A1.1", 10.0),
        ("A1.2", 10.1),
        ("A1.3", 10.2),
        ("A2.1", 10.0),
        ("A2.2", 10.0),
        ("A2.3", 10.1),
        ("B1.1", 11.0),
        ("B1.2", 11.1),
        ("B1.3", 11.3),
    ];

    fn types(s: &Store) -> Vec<(String, String)> {
        s.state()
            .unwrap()
            .piles
            .into_iter()
            .map(|p| (p.pile_id, p.pile_type))
            .collect()
    }
    fn type_of(s: &Store, id: &str) -> String {
        types(s).into_iter().find(|p| p.0 == id).unwrap().1
    }

    #[test]
    fn an_amendment_changes_types_without_touching_the_core() {
        let mut s = master();
        survey(&mut s, "s.csv", &ALL);
        let file = "Pile ID,Pile Type,Color\nA1.1,Y,RED\nA1.2,Y,\nA2.1,X,\n";
        let pre = s.amend_preview("fix.csv", file.as_bytes()).unwrap();
        assert!(pre.can_apply, "{:?}", pre.report.findings);
        assert_eq!(pre.piles_changed, 2);
        assert_eq!(pre.trackers_reoptimised, 1);
        let g = &pre.changes[0];
        assert_eq!(
            (g.field.as_str(), g.from.as_str(), g.to.as_str(), g.piles),
            ("pile_type", "X", "Y", 2)
        );
        assert_eq!(pre.changes[1].field, "color");
        // A preview changes nothing.
        assert_eq!(type_of(&s, "A1.1"), "X");
        assert!(
            s.amend_apply("fix.csv", file.as_bytes(), "", "me").is_err(),
            "a reason is needed"
        );

        let out = s
            .amend_apply("fix.csv", file.as_bytes(), "types changed on site", "me")
            .unwrap();
        assert!(out.report.accepted);
        assert_eq!(type_of(&s, "A1.1"), "Y");
        assert_eq!(type_of(&s, "A1.2"), "Y");
        assert_eq!(type_of(&s, "A1.3"), "X");
        // The core row itself is unchanged, and still locked.
        let core: String = s
            .conn
            .query_row(
                "SELECT pile_type FROM piles WHERE pile_id = 'A1.1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(core, "X");
        assert!(
            s.conn
                .execute("UPDATE piles SET pile_type = 'Z'", [])
                .is_err()
        );
        assert_eq!(
            s.meta("schema_version").unwrap().as_deref(),
            Some(SCHEMA_AMEND)
        );
        // Only the tracker whose types changed is optimised again.
        let run = s.optimize(false, "after amendment", 1).unwrap();
        assert_eq!(run.trackers_run, 1);
        // The same file again is refused; the history keeps it.
        let again = s
            .amend_apply("fix.csv", file.as_bytes(), "again", "me")
            .unwrap();
        assert!(!again.report.accepted);
        let list = s.amendments().unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].piles_changed, 2);
        let d = s
            .amendment_detail(list[0].amend_id)
            .unwrap()
            .unwrap()
            .detail
            .unwrap();
        assert_eq!(d.report.import_id, Some(list[0].amend_id));
        assert!(s.conn.execute("DELETE FROM amendments", []).is_err());
        assert!(
            s.conn
                .execute("UPDATE pile_amendments SET new_value = 'Z'", [])
                .is_err()
        );

        // Voided: the values before come back, and the tracker is optimised again.
        assert!(s.void_amendment(list[0].amend_id, "").is_err());
        s.void_amendment(list[0].amend_id, "wrong file").unwrap();
        assert!(s.void_amendment(list[0].amend_id, "twice").is_err());
        assert_eq!(type_of(&s, "A1.1"), "X");
        assert_eq!(s.optimize(false, "after void", 1).unwrap().trackers_run, 1);
        // ... and the file can be applied again.
        assert!(
            s.amend_apply("fix.csv", file.as_bytes(), "after all", "me")
                .unwrap()
                .report
                .accepted
        );
        assert_eq!(type_of(&s, "A1.1"), "Y");
    }

    #[test]
    fn later_amendments_win_and_voids_unwind_in_order() {
        let mut s = master();
        assert!(
            s.amend_apply("1.csv", b"Pile ID,Pile Type\nA1.1,Y\n", "one", "")
                .unwrap()
                .report
                .accepted
        );
        assert!(
            s.amend_apply("2.csv", b"Pile ID,Pile Type\nA1.1,Z\n", "two", "")
                .unwrap()
                .report
                .accepted
        );
        assert_eq!(type_of(&s, "A1.1"), "Z");
        let second = s.amendments().unwrap()[0].amend_id;
        let d = s.amendment_detail(second).unwrap().unwrap().detail.unwrap();
        assert_eq!(
            d.changes[0].from, "Y",
            "the change is from the value in use"
        );
        s.void_amendment(second, "no").unwrap();
        assert_eq!(type_of(&s, "A1.1"), "Y");
    }

    #[test]
    fn what_places_a_pile_cannot_be_amended() {
        let mut s = master();
        for (file, msg) in [
            ("Pile ID,Tracker,Pile Type\nA1.1,A2,Y\n", "Tracker differs"),
            (
                "Pile ID,Easting,Northing,Pile Type\nA1.1,0.5,0,Y\n",
                "Easting differs",
            ),
            ("Pile ID,Block,Pile Type\nA1.1,B,Y\n", "Block differs"),
            (
                "Pile ID,Pile Type\nA1.1,Y\nNEW.1,Y\n",
                "Pile not in the master list",
            ),
            ("Pile ID,Pile Type\nA1.1,Y\nA1.1,Z\n", "more than once"),
            ("Pile ID,Easting,Northing\nA1.1,0,0\n", "No column to amend"),
            ("Pile ID,Pile Type\nA1.1,X\n", "Nothing to change"),
        ] {
            let out = s
                .amend_apply("bad.csv", file.as_bytes(), "test", "")
                .unwrap();
            assert!(!out.report.accepted && !out.can_apply, "{file}");
            assert!(
                out.report.findings.iter().any(|f| f.message.contains(msg)),
                "{file}: {:?}",
                out.report.findings
            );
        }
        assert!(s.amendments().unwrap().is_empty());
        assert_eq!(type_of(&s, "A1.1"), "X");
        // The same positions and tracker, with a new type: accepted.
        let ok = "Pile ID,Tracker,Block,Easting,Northing,Pile Type\nA1.1,A1,A,0.0004,0,Y\n";
        assert!(
            s.amend_apply("ok.csv", ok.as_bytes(), "test", "")
                .unwrap()
                .report
                .accepted
        );
    }

    #[test]
    fn amendments_reach_the_other_computers() {
        let mut a = master();
        survey(&mut a, "s.csv", &ALL);
        let shared = {
            let b = a.snapshot("a").unwrap();
            a.mark_saved().unwrap();
            b
        };
        let mut b = Store::open_in_memory().unwrap();
        assert_eq!(b.incoming(&shared, "b", 1).unwrap().action, "adopted");
        // A amends, B imports a survey: both are kept.
        assert!(
            a.amend_apply(
                "fix.csv",
                b"Pile ID,Pile Type\nB1.1,Y\n",
                "site change",
                "a"
            )
            .unwrap()
            .report
            .accepted
        );
        let from_a = a.snapshot("a").unwrap();
        a.mark_saved().unwrap();
        survey(&mut b, "s2.csv", &[("A1.1", 10.05)]);
        let rep = b.incoming(&from_a, "b", 1).unwrap();
        assert_eq!(rep.action, "merged", "{}", rep.message);
        assert_eq!(type_of(&b, "B1.1"), "Y");
        assert_eq!(
            b.meta("schema_version").unwrap().as_deref(),
            Some(SCHEMA_AMEND)
        );
        // B's copy goes back to the folder; A takes it and keeps the amendment.
        let from_b = b.snapshot("b").unwrap();
        b.mark_saved().unwrap();
        a.incoming(&from_b, "a", 1).unwrap();
        assert_eq!(type_of(&a, "B1.1"), "Y");
        assert_eq!(a.amendments().unwrap().len(), 1);
        // A void on one computer reaches the other through a merge.
        let id = b.amendments().unwrap()[0].amend_id;
        b.void_amendment(id, "wrong").unwrap();
        survey(&mut a, "s3.csv", &[("A1.2", 10.15)]);
        let from_a = a.snapshot("a").unwrap();
        a.mark_saved().unwrap();
        let rep = b.incoming(&from_a, "b", 1).unwrap();
        assert_eq!(rep.action, "merged", "{}", rep.message);
        assert_eq!(type_of(&b, "B1.1"), "X");
        assert!(b.amendments().unwrap()[0].voided_at.is_some());
    }
}

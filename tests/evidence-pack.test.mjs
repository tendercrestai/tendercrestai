import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  PACK_KINDS,
  PACK_OVERRIDE_NONE,
  classifySource,
  buildPackState,
} from "../assets/evidence-pack.mjs";

// Guided evidence pack (seed-the-library, slice 2, Dec 10, 2026):
// deterministic filename + short content-sample classification, pack
// state transitions, and manual overrides. No AI/model is involved, so
// every expectation here is exact, not approximate.
const root = new URL("../", import.meta.url);
const kindIds = () => PACK_KINDS.map((k) => k.id);

test("pack kinds are the five documents from the brief, in order", () => {
  assert.deepEqual(kindIds(), [
    "capability",
    "past-performance",
    "rate-card",
    "team-bios",
    "compliance",
  ]);
  for (const kind of PACK_KINDS) {
    assert.ok(kind.label.length > 0, kind.id);
    assert.ok(kind.example.length > 20, kind.id + " must show what it should contain");
  }
});

test("classifier: each kind from filename", () => {
  const cases = {
    capability: ["Capability Statement.pdf", "ACME_Capabilities-2026.docx", "Company Profile.txt"],
    "past-performance": ["Past Performance.pdf", "Project Experience Summary.docx", "Case Studies 2025.pdf"],
    "rate-card": ["Rate Card 2026.pdf", "Pricing Schedule.docx", "Hourly Rates.txt"],
    "team-bios": ["Team Bios.pdf", "Key Personnel Resumes.docx", "Leadership Team.txt"],
    compliance: ["ISO 9001 Certificate.pdf", "Compliance and Certifications.docx", "SAM Registration.txt"],
  };
  for (const [kind, names] of Object.entries(cases)) {
    for (const fileName of names) {
      assert.deepEqual(
        classifySource({ fileName }),
        { kind, basis: "filename" },
        fileName + " must classify as " + kind,
      );
    }
  }
});

test("classifier: each kind from content when the filename says nothing", () => {
  const cases = {
    capability: "Our capability statement describes core competencies, NAICS codes, and what we do for federal clients.",
    "past-performance": "Past performance: three similar projects, contract value $2.4M, period of performance 2022-2025.",
    "rate-card": "Labor category Senior Analyst, hourly rate $185, fully burdened. Price per hour as listed.",
    "team-bios": "Jane Doe, Program Manager. Fifteen years of experience. Education: MBA. Professional experience in delivery.",
    compliance: "Certified to ISO 9001 and ISO 27001. SOC 2 Type II. Registered in SAM.gov. Insurance on file.",
  };
  for (const [kind, text] of Object.entries(cases)) {
    assert.deepEqual(
      classifySource({ fileName: "Document1.pdf", text }),
      { kind, basis: "content" },
      kind + " must classify from content",
    );
  }
});

test("classifier: unknown files stay unknown, and one generic phrase is not enough", () => {
  assert.equal(classifySource({ fileName: "Meeting Notes 2026-11-02.pdf" }), null);
  assert.equal(classifySource({ fileName: "Document1.pdf", text: "Quarterly update for the team." }), null);
  assert.equal(classifySource({}), null);
  assert.equal(classifySource({ fileName: "Document1.pdf", text: "Education is important to us." }), null);
});

test("classifier: filename beats content, longest filename match wins, ties keep pack order", () => {
  // Filename says rate card; content says capability. Filename wins.
  assert.deepEqual(
    classifySource({ fileName: "Rate Card.pdf", text: "Our capability statement and core competencies." }),
    { kind: "rate-card", basis: "filename" },
  );
  // "Capability statement and rate card": "capability" (10 chars) is a
  // longer match than "rate card" (9), so one document covers one kind.
  assert.deepEqual(
    classifySource({ fileName: "Capability statement and rate card.pdf" }),
    { kind: "capability", basis: "filename" },
  );
  // Two distinctive content phrases at equal weight: the earlier kind in
  // pack order wins, so the result is deterministic, not first-seen.
  assert.deepEqual(
    classifySource({ fileName: "Document1.pdf", text: "Rate card enclosed. Also our capability statement." }),
    { kind: "capability", basis: "content" },
  );
});

test("classifier: short generic words need word boundaries", () => {
  // "bio" must not match "biotech", "iso" must not match "isolated".
  assert.equal(classifySource({ fileName: "Biotech Overview.pdf" }), null);
  assert.equal(classifySource({ fileName: "Isolated Systems.pdf" }), null);
  assert.deepEqual(classifySource({ fileName: "Bio.pdf" }), { kind: "team-bios", basis: "filename" });
  assert.deepEqual(classifySource({ fileName: "ISO.pdf" }), { kind: "compliance", basis: "filename" });
});

const ready = (id, fileName, text) => ({ id, fileName, status: "Ready", text });
const doc = (id, fileName, status = "Ready") => ({ id, fileName, status });

test("pack state: empty, partial, and complete transitions", () => {
  const empty = buildPackState([]);
  assert.equal(empty.presentCount, 0);
  assert.equal(empty.complete, false);
  assert.equal(empty.next, "capability");
  assert.deepEqual(empty.covered, []);

  const partial = buildPackState([
    ready("1", "Capability Statement.pdf"),
    ready("2", "Rate Card 2026.pdf"),
  ]);
  assert.equal(partial.presentCount, 2);
  assert.equal(partial.complete, false);
  assert.equal(partial.next, "past-performance");
  assert.deepEqual(partial.covered, ["capability", "rate-card"]);
  assert.equal(partial.byKind.capability[0].id, "1");
  assert.equal(partial.byKind["rate-card"][0].basis, "filename");

  const complete = buildPackState([
    ready("1", "Capability Statement.pdf"),
    ready("2", "Past Performance.pdf"),
    ready("3", "Rate Card 2026.pdf"),
    ready("4", "Team Bios.pdf"),
    ready("5", "ISO 9001 Certificate.pdf"),
  ]);
  assert.equal(complete.presentCount, 5);
  assert.equal(complete.complete, true);
  assert.equal(complete.next, null);
  assert.deepEqual(complete.unknown, []);
});

test("pack state: only Ready sources count, and unclassified sources are listed", () => {
  const state = buildPackState([
    ready("1", "Capability Statement.pdf"),
    doc("2", "Rate Card 2026.pdf", "Uploaded"),
    doc("3", "Rate Card 2026.pdf", "Failed"),
    doc("4", "Rate Card 2026.pdf", "Archived"),
    ready("5", "Meeting Notes.pdf"),
  ]);
  assert.equal(state.presentCount, 1);
  assert.equal(state.next, "past-performance");
  assert.deepEqual(state.byKind["rate-card"], []);
  assert.deepEqual(state.unknown.map((d) => d.id), ["5"]);
});

test("pack state: a document classified from content counts, with its basis recorded", () => {
  const state = buildPackState([
    ready("1", "Document1.pdf", "Labor category Senior Analyst, hourly rate $185, fully burdened."),
  ]);
  assert.equal(state.presentCount, 1);
  assert.equal(state.next, "capability");
  assert.equal(state.byKind["rate-card"][0].basis, "content");
});

test("pack state: manual override reassigns, excludes, and beats classification", () => {
  const sources = [
    ready("1", "Past Performance.pdf"),
    ready("2", "Rate Card 2026.pdf"),
    ready("3", "Meeting Notes.pdf"),
  ];
  // A source classified as past performance is really a rate card.
  const reassigned = buildPackState(sources, { 1: "rate-card" });
  assert.deepEqual(reassigned.byKind["past-performance"], []);
  assert.deepEqual(reassigned.byKind["rate-card"].map((d) => d.id), ["1", "2"]);
  assert.equal(reassigned.byKind["rate-card"][0].basis, "override");
  assert.equal(reassigned.next, "capability");
  assert.deepEqual(reassigned.unknown.map((d) => d.id), ["3"]);

  // Excluding a document removes it from the pack without listing it
  // as unclassified.
  const excluded = buildPackState(sources, { 1: PACK_OVERRIDE_NONE });
  assert.deepEqual(excluded.byKind["past-performance"], []);
  assert.deepEqual(excluded.unknown.map((d) => d.id), ["3"]);
  assert.equal(excluded.byDocument["1"].basis, "excluded");

  // An unknown override value is ignored: auto-detect applies.
  const ignored = buildPackState(sources, { 1: "not-a-kind", 99: "rate-card" });
  assert.equal(ignored.byKind["past-performance"][0].id, "1");
  assert.equal(ignored.presentCount, 2);

  // An override can also promote an unclassified document into the pack.
  const promoted = buildPackState(sources, { 3: "team-bios" });
  assert.deepEqual(promoted.unknown, []);
  assert.equal(promoted.byKind["team-bios"][0].basis, "override");
});

test("wiring: knowledge page derives the pack, the dashboard links to it, and the build ships the module", async () => {
  const knowledge = await readFile(new URL("assets/knowledge.mjs", root), "utf8");
  assert.match(knowledge, /from '\.\/evidence-pack\.mjs'/);
  assert.match(knowledge, /buildPackState\(/);
  assert.match(knowledge, /updatePack\(\)/);
  assert.match(knowledge, /packOverrides/);
  assert.ok(!knowledge.includes("evidence-pack.mjs', {"), "no extra import options");

  const html = await readFile(new URL("knowledge.html", root), "utf8");
  for (const id of ["evidence-pack", "pack-summary", "pack-next", "pack-list", "pack-unknown"]) {
    assert.ok(html.includes('id="' + id + '"'), "knowledge.html must contain #" + id);
  }
  assert.ok(html.includes("the five documents that cover most RFPs"), "pack heading must name the five documents");

  const workspace = await readFile(new URL("assets/workspace.mjs", root), "utf8");
  assert.match(workspace, /\/knowledge\.html#evidence-pack/);
  assert.match(workspace, /r\.next==='Knowledge Library'/);

  const build = await readFile(new URL("scripts/build-site.mjs", root), "utf8");
  assert.ok(build.includes('"evidence-pack.mjs"'), "build-site must ship the pack module");
  const css = await readFile(new URL("assets/knowledge.css", root), "utf8");
  assert.match(css, /#pack-list/);
});

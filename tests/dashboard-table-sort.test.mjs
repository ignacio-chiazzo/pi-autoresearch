import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";

function createDashboard() {
  const html = readFileSync(new URL("../assets/template.html", import.meta.url), "utf8");
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1].replace("    initializePage();", "");
  const nodes = new Map();
  const makeNode = () => {
    const listeners = new Map();
    return {
      textContent: "",
      _innerHTML: "",
      get innerHTML() {
        return this._innerHTML;
      },
      set innerHTML(val) {
        this._innerHTML = val;
        if (val === "") this.children = [];
      },
      className: "",
      style: {},
      children: [],
      appendChild(child) {
        this.children.push(child);
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, event) {
        for (const fn of listeners.get(type) ?? []) fn(event);
      },
      querySelectorAll() {
        return [];
      },
    };
  };
  const document = {
    activeElement: null,
    createElement: makeNode,
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, makeNode());
      return nodes.get(id);
    },
  };
  const context = vm.createContext({ document });
  vm.runInContext(
    script +
      ";globalThis.api = { parseAutoresearchText, applyParsedData, applyObjectivesView, renderTable, wireTableSort, toggleTableSort, tableColumns, sortedRunEntries, tableSort, session };",
    context,
  );
  return { ...context.api, document };
}

function logOf(entries) {
  return entries.map((entry) => JSON.stringify(entry)).join("\n");
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function rowRuns(api) {
  return api.document.getElementById("table-body").children.map((tr) => {
    const match = tr.innerHTML.match(/<td class="mono">#(\d+)<\/td>/);
    return Number(match[1]);
  });
}

function bestRowRun(api) {
  const bestRow = api.document.getElementById("table-body").children.find((tr) => tr.className === "best-row");
  if (!bestRow) return null;
  const match = bestRow.innerHTML.match(/<td class="mono">#(\d+)<\/td>/);
  return Number(match[1]);
}

test("single-metric table exposes Run, Status, metric column, and Confidence as sortable", () => {
  const api = createDashboard();
  const parsed = api.parseAutoresearchText(
    logOf([
      { type: "config", name: "Latency", metricName: "Total median ms", metricUnit: "ms", bestDirection: "lower" },
      { run: 1, metric: 120, status: "keep", confidence: null },
      { run: 2, metric: 100, status: "keep", confidence: 2.4 },
    ]),
  );
  api.applyParsedData(parsed.config, parsed.runs);
  api.renderTable();

  const sortableLabels = plain(api.tableColumns().filter((c) => c.sortKey).map((c) => c.label));
  assert.deepEqual(sortableLabels, ["Run", "Status", "Total median ms", "Confidence"]);

  const headHtml = api.document.getElementById("table-head").innerHTML;
  assert.match(headHtml, /data-sort-key="run" aria-sort="ascending"/);
  assert.match(headHtml, /data-sort-key="status" aria-sort="none"/);
  assert.match(headHtml, /id="metric-header" class="sortable" data-sort-key="metric" aria-sort="none"/);
  assert.match(headHtml, /<span>Total median ms<\/span>/);
  assert.match(headHtml, /data-sort-key="confidence" aria-sort="none"/);
  assert.match(headHtml, /<th>Δ baseline<\/th>/);
  assert.match(headHtml, /<th>Commit<\/th>/);
});

test("clicking Run, Status, metric, and Confidence sorts rows cleanly and keeps best-row highlight intact", () => {
  const api = createDashboard();
  const parsed = api.parseAutoresearchText(
    logOf([
      { type: "config", name: "Latency", metricName: "Total median ms", metricUnit: "ms", bestDirection: "lower" },
      { run: 1, metric: 120, status: "keep", confidence: null },
      { run: 2, metric: 130, status: "discard", confidence: 0.4 },
      { run: 3, metric: 0, status: "crash", confidence: null },
      { run: 4, metric: 85, status: "keep", confidence: 3.2 },
      { run: 5, metric: 95, status: "checks_failed", confidence: 1.5 },
      { run: 6, metric: 105, status: "keep", confidence: 1.8 },
    ]),
  );
  api.applyParsedData(parsed.config, parsed.runs);
  api.renderTable();

  // Default: Run ascending
  assert.deepEqual(rowRuns(api), [1, 2, 3, 4, 5, 6]);
  assert.equal(bestRowRun(api), 4);

  // Toggle Run -> descending
  api.toggleTableSort("run");
  assert.deepEqual(plain(api.tableSort), { key: "run", direction: "desc" });
  assert.deepEqual(rowRuns(api), [6, 5, 4, 3, 2, 1]);
  assert.equal(bestRowRun(api), 4);

  // Sort by Status -> ascending (keep, discard, checks_failed, crash; run order tie-break)
  api.toggleTableSort("status");
  assert.deepEqual(plain(api.tableSort), { key: "status", direction: "asc" });
  assert.deepEqual(rowRuns(api), [1, 4, 6, 2, 5, 3]);
  assert.equal(bestRowRun(api), 4);

  // Toggle Status -> descending (crash, checks_failed, discard, keep)
  api.toggleTableSort("status");
  assert.deepEqual(rowRuns(api), [3, 5, 2, 1, 4, 6]);

  // Sort by Total median ms (lower is better -> defaults to ascending, crashes stay at bottom)
  api.toggleTableSort("metric");
  assert.deepEqual(plain(api.tableSort), { key: "metric", direction: "asc" });
  assert.deepEqual(rowRuns(api), [4, 5, 6, 1, 2, 3]);
  assert.equal(bestRowRun(api), 4);

  // Toggle Total median ms -> descending (crashes STILL stay at bottom)
  api.toggleTableSort("metric");
  assert.deepEqual(plain(api.tableSort), { key: "metric", direction: "desc" });
  assert.deepEqual(rowRuns(api), [2, 1, 6, 5, 4, 3]);
  assert.equal(bestRowRun(api), 4);

  // Sort by Confidence -> defaults to descending, missing values at bottom
  api.toggleTableSort("confidence");
  assert.deepEqual(plain(api.tableSort), { key: "confidence", direction: "desc" });
  assert.deepEqual(rowRuns(api), [4, 6, 5, 2, 1, 3]);

  // Toggle Confidence -> ascending, missing values STILL at bottom
  api.toggleTableSort("confidence");
  assert.deepEqual(plain(api.tableSort), { key: "confidence", direction: "asc" });
  assert.deepEqual(rowRuns(api), [2, 5, 6, 4, 1, 3]);

  // Underlying session.runs is never mutated
  assert.deepEqual(
    plain(api.session.runs.map((r) => r.run)),
    [1, 2, 3, 4, 5, 6],
  );
});

test("higher-is-better metric defaults to descending on first click", () => {
  const api = createDashboard();
  const parsed = api.parseAutoresearchText(
    logOf([
      { type: "config", name: "Throughput", metricName: "tps", metricUnit: "tok/s", bestDirection: "higher" },
      { run: 1, metric: 100, status: "keep" },
      { run: 2, metric: 0, status: "crash" },
      { run: 3, metric: 250, status: "keep" },
      { run: 4, metric: 180, status: "discard" },
    ]),
  );
  api.applyParsedData(parsed.config, parsed.runs);
  api.renderTable();

  api.toggleTableSort("metric");
  assert.deepEqual(plain(api.tableSort), { key: "metric", direction: "desc" });
  assert.deepEqual(rowRuns(api), [3, 4, 1, 2]);
  assert.equal(bestRowRun(api), 3);

  api.toggleTableSort("metric");
  assert.deepEqual(plain(api.tableSort), { key: "metric", direction: "asc" });
  assert.deepEqual(rowRuns(api), [1, 4, 3, 2]);
});

test("multi-objective table allows sorting by each objective and resets when objective disappears", () => {
  const api = createDashboard();
  const objectives = [
    { name: "snapshot_ms", unit: "ms", direction: "lower", weight: 1, baseline: 100, value: 90, deltaPct: -10, better: true },
    { name: "throughput", unit: "ops/s", direction: "higher", weight: 1, baseline: 50, value: 80, deltaPct: 60, better: true },
  ];
  const parsed = api.parseAutoresearchText(
    logOf([
      { type: "config", name: "Multi", metricName: "snapshot_ms", metricUnit: "ms", bestDirection: "lower" },
      { run: 1, metric: 100, metrics: { throughput: 50 }, status: "keep", confidence: 1.0 },
      { run: 2, metric: 0, metrics: {}, status: "crash", confidence: null },
      { run: 3, metric: 70, metrics: { throughput: 60 }, status: "keep", confidence: 2.5 },
      { run: 4, metric: 90, metrics: { throughput: 80 }, status: "keep", confidence: 3.1 },
    ]),
  );
  api.applyParsedData(parsed.config, parsed.runs);
  api.applyObjectivesView({
    objectives: {
      strategy: "geomean",
      kneeRun: 4,
      kneeDeltaPct: 20,
      frontierRuns: [],
      objectives,
      monitors: [],
    },
  });
  api.renderTable();

  assert.deepEqual(
    plain(api.tableColumns().filter((c) => c.sortKey).map((c) => c.label)),
    ["Run", "Status", "snapshot_ms", "throughput", "Confidence"],
  );

  // Higher-is-better objective defaults to desc, missing at bottom
  api.toggleTableSort("objective:throughput");
  assert.deepEqual(plain(api.tableSort), { key: "objective:throughput", direction: "desc" });
  assert.deepEqual(rowRuns(api), [4, 3, 1, 2]);
  assert.equal(bestRowRun(api), 4);

  // Lower-is-better objective defaults to asc, crash at bottom
  api.toggleTableSort("objective:snapshot_ms");
  assert.deepEqual(plain(api.tableSort), { key: "objective:snapshot_ms", direction: "asc" });
  assert.deepEqual(rowRuns(api), [3, 4, 1, 2]);
  assert.equal(bestRowRun(api), 4);

  // Switching back to single-metric resets invalid objective sort key to Run asc
  api.applyObjectivesView({ objectives: null });
  api.renderTable();
  assert.deepEqual(plain(api.tableSort), { key: "run", direction: "asc" });
  assert.deepEqual(rowRuns(api), [1, 2, 3, 4]);
});

test("wireTableSort handles delegated clicks on sortable headers and ignores non-sortable headers", () => {
  const api = createDashboard();
  const parsed = api.parseAutoresearchText(
    logOf([
      { type: "config", name: "Latency", metricName: "Total median ms", metricUnit: "ms", bestDirection: "lower" },
      { run: 1, metric: 200, status: "keep" },
      { run: 2, metric: 100, status: "keep" },
    ]),
  );
  api.applyParsedData(parsed.config, parsed.runs);
  api.wireTableSort();
  api.renderTable();

  const head = api.document.getElementById("table-head");

  // Non-sortable header click -> no change
  head.dispatch("click", { target: { closest: () => null } });
  assert.deepEqual(plain(api.tableSort), { key: "run", direction: "asc" });

  // Sortable metric header click -> sorts by metric asc
  const metricTh = { dataset: { sortKey: "metric" } };
  head.dispatch("click", { target: { closest: () => metricTh } });
  assert.deepEqual(plain(api.tableSort), { key: "metric", direction: "asc" });
  assert.deepEqual(rowRuns(api), [2, 1]);
});

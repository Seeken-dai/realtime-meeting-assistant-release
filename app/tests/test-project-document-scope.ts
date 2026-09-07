import assert from "node:assert/strict";
import { ProjectDocumentRequestGate } from "../src/project-document-scope.ts";

const gate = new ProjectDocumentRequestGate();
let current: string[] = [];

const apply = (request: ReturnType<ProjectDocumentRequestGate["begin"]>, ids: string[]) => {
  if (gate.isCurrent(request)) current = ids;
};

const a = gate.begin("A");
current = [];
const b = gate.begin("B");
current = [];
apply(b, ["b-1"]);
apply(a, ["a-late"]);
assert.deepEqual(current, ["b-1"], "late A response must not replace B scope");

const noProject = gate.begin(null);
current = [];
apply(b, ["b-late"]);
assert.deepEqual(current, [], "clearing the project must invalidate old responses");
assert.equal(gate.isCurrent(noProject), true);

const refresh1 = gate.begin("B");
const refresh2 = gate.begin("B");
apply(refresh1, ["stale-refresh"]);
apply(refresh2, ["fresh-refresh"]);
assert.deepEqual(current, ["fresh-refresh"], "latest refresh wins for the same project");

const failed = gate.begin("C");
current = [];
if (gate.isCurrent(failed)) current = [];
assert.deepEqual(current, [], "current request failure leaves an empty safe scope");

console.log("ok: A/B/no-project/failure/refresh project scope races");

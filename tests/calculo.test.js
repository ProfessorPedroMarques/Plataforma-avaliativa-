import test from "node:test";
import assert from "node:assert/strict";
import { average, weightedAverage, validEvaluations, finalIndividualGrade, toScale10 } from "../src/utils/rubricCalculation.js";

test("média individual: (8,5 + 9,0 + 7,5) ÷ 3 = 8,33", () => {
  assert.equal(average([8.5, 9, 7.5]), 8.33);
});

test("nota final individual: (9,0 + 8,0) ÷ 2 = 8,5", () => {
  assert.equal(finalIndividualGrade(9, 8), 8.5);
});

test("arredonda o meio para cima, sem erro de ponto flutuante", () => {
  assert.equal(average([8.33, 8]), 8.17); // 8,165 — toFixed(2) daria 8,16
  assert.equal(average([1, 1.01]), 1.01); // 1,005
  assert.equal(average([9.99, 10]), 10);
});

test("sem avaliações a média é nula, não zero", () => {
  assert.equal(average([]), null);
  assert.equal(finalIndividualGrade(null, 8), null);
  assert.equal(finalIndividualGrade(8, null), null);
  assert.equal(toScale10(5, 0), null);
});

test("nota zero de verdade entra na média", () => {
  assert.equal(average([0, 10]), 5);
});

test("média ponderada respeita os pesos e exige todas as notas", () => {
  assert.equal(weightedAverage([{ grade: 8, weight: 60 }, { grade: 6, weight: 40 }]), 7.2);
  assert.equal(weightedAverage([{ grade: 8, weight: 1 }, { grade: null, weight: 1 }]), null);
  assert.equal(weightedAverage([{ grade: 8, weight: 0 }, { grade: 6, weight: 0 }]), null);
});

test("ignora avaliações incompletas e duplicadas do mesmo professor", () => {
  const valid = validEvaluations([
    { teacherId: "a", complete: true, grade: 5 }, { teacherId: "a", complete: true, grade: 7 }, { teacherId: "b", complete: false, grade: 1 }
  ]);
  assert.deepEqual(valid.map(e => e.grade), [7]);
});

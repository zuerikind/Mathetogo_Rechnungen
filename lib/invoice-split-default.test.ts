import { describe, expect, it } from "vitest";
import { resolveSplitDefault, type RecipientPair } from "./invoice-split-default";

const r = (name: string) => ({ name, street: "Teststrasse", houseNo: "1", zip: "8000", town: "Zürich", country: "CH" });
const pair: RecipientPair = [r("Anna Muster"), r("Ben Muster")];
const other: RecipientPair = [r("Cara Test"), r("Dan Test")];

describe("resolveSplitDefault", () => {
  it("nichts gespeichert, keine Aufteilung: Einzelrechnung", () => {
    expect(resolveSplitDefault(null, null)).toEqual({ enabled: false, source: "none", recipients: null });
  });
  it("nichts gespeichert, letzte Abrechnung war aufgeteilt: 50/50 vorausgewählt", () => {
    expect(resolveSplitDefault(null, pair)).toEqual({ enabled: true, source: "last-invoice", recipients: pair });
  });
  it("gespeicherte Einstellung schlägt die letzte Abrechnung", () => {
    const d = resolveSplitDefault({ enabled: true, recipientsJson: other }, pair);
    expect(d).toEqual({ enabled: true, source: "saved", recipients: other });
  });
  it("ausdrücklicher Widerruf schlägt die letzte Abrechnung, Empfänger bleiben", () => {
    const d = resolveSplitDefault({ enabled: false, recipientsJson: pair }, pair);
    expect(d).toEqual({ enabled: false, source: "saved", recipients: pair });
  });
  it("Widerruf ohne eigene Empfänger nutzt die der letzten Abrechnung nur zum Ausfüllen", () => {
    expect(resolveSplitDefault({ enabled: false, recipientsJson: null }, pair)).toEqual({
      enabled: false, source: "saved", recipients: pair,
    });
  });
  it("aktiviert, aber ohne brauchbare Empfänger: nicht vorausgewählt", () => {
    expect(resolveSplitDefault({ enabled: true, recipientsJson: [{ name: "x" }] }, null).enabled).toBe(false);
  });
});

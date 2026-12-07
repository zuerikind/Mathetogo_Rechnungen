/**
 * Dauerhafte 50/50-Einstellung je Schüler — reine Entscheidungslogik.
 * Vorrang: ausdrücklich gespeicherte Einstellung > letzte gültige Abrechnung > Einzelrechnung.
 */
import { parseRecipients, type SplitRecipient } from "./invoice-split";

export type RecipientPair = [SplitRecipient, SplitRecipient];

export type SplitDefault = {
  enabled: boolean;
  source: "saved" | "last-invoice" | "none";
  /** Zum Vorausfüllen; nach einem Widerruf bleiben sie erhalten. */
  recipients: RecipientPair | null;
};

/** Gespeicherte Empfänger prüfen; unbrauchbare Daten gelten als «keine». */
export function readSavedRecipients(json: unknown): RecipientPair | null {
  try {
    return parseRecipients(json);
  } catch {
    return null;
  }
}

/**
 * @param saved  Zeile aus StudentSplitDefault oder null
 * @param last   Empfänger der letzten gültigen Abrechnung, falls diese aufgeteilt war; sonst null
 */
export function resolveSplitDefault(
  saved: { enabled: boolean; recipientsJson: unknown } | null,
  last: RecipientPair | null
): SplitDefault {
  if (saved) {
    const recipients = readSavedRecipients(saved.recipientsJson) ?? last;
    // Aktiviert, aber ohne brauchbare Empfänger: nichts vorauswählen, was sich nicht ausfüllen lässt.
    return { enabled: saved.enabled && recipients !== null, source: "saved", recipients };
  }
  if (last) return { enabled: true, source: "last-invoice", recipients: last };
  return { enabled: false, source: "none", recipients: null };
}

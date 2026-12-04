import { Path, Rect, StyleSheet, Svg, Text, View } from "@react-pdf/renderer";
import qrcode from "qrcode-generator";
import { recipientAddressLines, type SplitRecipient } from "@/lib/invoice-split";
import { buildQrPayload, CREDITOR, formatIban, formatQrAmount } from "@/lib/qr-bill";

const mm = (v: number) => (v * 72) / 25.4;

const styles = StyleSheet.create({
  slip: { position: "absolute", left: 0, bottom: 0, width: mm(210), height: mm(105), borderTopWidth: 0.5, borderTopStyle: "dashed", color: "#000" },
  // lineHeight je Textstil: am Container gesetzt rechnet react-pdf mit dessen Schriftgroesse 18.
  title: { fontFamily: "Helvetica-Bold", fontSize: 11, lineHeight: 1.15 },
  headSmall: { fontFamily: "Helvetica-Bold", fontSize: 6, marginTop: 5, lineHeight: 1.15 },
  textSmall: { fontSize: 8, lineHeight: 1.15 },
  head: { fontFamily: "Helvetica-Bold", fontSize: 8, marginTop: 6, lineHeight: 1.15 },
  text: { fontSize: 10, lineHeight: 1.15 },
});

const at = (x: number, y: number, w: number) => ({ position: "absolute" as const, left: mm(x), top: mm(y), width: mm(w) });

function qrPath(payload: string, sizePt: number): string {
  // UTF-8 und Fehlerkorrektur M sind vom Standard vorgegeben.
  // Eigener Encoder: stringToBytesFuncs fehlt im ES-Modul, das der Server-Build laedt.
  qrcode.stringToBytes = (s: string) => Array.from(new TextEncoder().encode(s));
  const qr = qrcode(0, "M");
  qr.addData(payload, "Byte");
  qr.make();
  const n = qr.getModuleCount();
  const u = sizePt / n;
  let d = "";
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      if (qr.isDark(row, col)) d += `M${(col * u).toFixed(3)} ${(row * u).toFixed(3)}h${u.toFixed(3)}v${u.toFixed(3)}h-${u.toFixed(3)}z`;
    }
  }
  return d;
}

export function QrBill({ rappen, debtor, message }: { rappen: number; debtor: SplitRecipient; message: string }) {
  const size = mm(46);
  const k = size / 46; // 1 mm im QR-Feld
  const account = (small: boolean) => (
    <>
      <Text style={small ? styles.headSmall : styles.head}>Konto / Zahlbar an</Text>
      {[formatIban(CREDITOR.iban), CREDITOR.name, ...recipientAddressLines(CREDITOR)].map((line) => (
        <Text key={line} style={small ? styles.textSmall : styles.text}>{line}</Text>
      ))}
      {small ? null : (
        <>
          <Text style={styles.head}>Zusätzliche Informationen</Text>
          <Text style={styles.text}>{message}</Text>
        </>
      )}
      <Text style={small ? styles.headSmall : styles.head}>Zahlbar durch</Text>
      {[debtor.name, ...recipientAddressLines(debtor)].map((line, i) => (
        <Text key={i} style={small ? styles.textSmall : styles.text}>{line}</Text>
      ))}
    </>
  );
  const amount = (small: boolean, x: number, w: number) => (
    <View style={[at(x, 70, w), { flexDirection: "row" }]}>
      <View style={{ width: mm(small ? 12 : 15) }}>
        <Text style={small ? styles.headSmall : styles.head}>Währung</Text>
        <Text style={small ? styles.textSmall : styles.text}>CHF</Text>
      </View>
      <View>
        <Text style={small ? styles.headSmall : styles.head}>Betrag</Text>
        <Text style={small ? styles.textSmall : styles.text}>{formatQrAmount(rappen)}</Text>
      </View>
    </View>
  );

  return (
    <View style={styles.slip}>
      <View style={at(5, 5, 52)}>
        <Text style={styles.title}>Empfangsschein</Text>
        {account(true)}
      </View>
      {amount(true, 5, 52)}
      <Text style={[at(5, 83, 52), styles.headSmall, { textAlign: "right" }]}>Annahmestelle</Text>
      <View style={{ position: "absolute", left: mm(62), top: 0, height: mm(105), borderLeftWidth: 0.5, borderLeftStyle: "dashed" }} />
      <Text style={[at(67, 5, 46), styles.title]}>Zahlteil</Text>
      <Svg style={{ position: "absolute", left: mm(67), top: mm(17), width: size, height: size }} viewBox={`0 0 ${size} ${size}`}>
        <Path d={qrPath(buildQrPayload({ rappen, debtor, message }), size)} fill="#000" />
        {/* Schweizerkreuz, 7 mm */}
        <Rect x={19.5 * k} y={19.5 * k} width={7 * k} height={7 * k} fill="#fff" />
        <Rect x={20 * k} y={20 * k} width={6 * k} height={6 * k} fill="#000" />
        <Rect x={22.45 * k} y={21.05 * k} width={1.1 * k} height={3.9 * k} fill="#fff" />
        <Rect x={21.05 * k} y={22.45 * k} width={3.9 * k} height={1.1 * k} fill="#fff" />
      </Svg>
      {amount(false, 67, 46)}
      <View style={at(118, 3, 87)}>{account(false)}</View>
    </View>
  );
}

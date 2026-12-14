import {readFile} from "node:fs/promises";
import {PDFArray, PDFDocument, PDFName, StandardFonts, decodePDFRawStream, rgb} from "pdf-lib";

const templatePath = "server/templates/world-chronicle.pdf";
const ink = rgb(0.14, 0.25, 0.25);
const accent = rgb(0.17, 0.43, 0.36);
const missing = "Not recorded";
const value = input => input ?? missing;
const change = (start, end) => start == null || end == null ? missing : (end > start ? "+" : "") + (end - start);
const clean = text => String(text).normalize("NFC").replace(/[–—]/g, "-")
  .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();
const worldDate = data => data.day == null ? missing : `Day ${data.day}, ${String(data.hour ?? "?").padStart(2, "0")}:00`;
const eventText = event => `Tick ${event.tick} | ${event.title} - ${event.summary}`;
const search = (events, pattern) => events.filter(event => pattern.test(event.title));
const lines = (events, count = 3) => events.length ? events.slice(-count).map(eventText) : ["No matching events recorded."];

function removePlaceholders(doc, page) {
  const contents = page.node.Contents();
  const streams = contents instanceof PDFArray ? contents.asArray() : [contents];
  const updated = streams.map(ref => {
    const source = Buffer.from(decodePDFRawStream(doc.context.lookup(ref)).decode()).toString("latin1");
    const cleaned = source.replace(/^BT[^\r\n]*\{\{[^\r\n]*ET\r?\n/gm, "");
    if (cleaned.includes("{{")) throw new Error("Unrecognized chronicle placeholder");
    return doc.context.register(doc.context.flateStream(Buffer.from(cleaned, "latin1")));
  });
  page.node.set(PDFName.of("Contents"), doc.context.obj(updated));
}

function textWriter(page, font) {
  return (input, x, y, width = 482, size = 10, maxLines = 1) => {
    const safe = [...clean(input)].map(char => {
      try { font.encodeText(char); return char; } catch { return "?"; }
    }).join("");
    const measure = text => font.widthOfTextAtSize(text, size);
    const words = safe.split(" ");
    const rows = [];
    let row = "";
    for (const word of words) {
      const next = row ? row + " " + word : word;
      if (measure(next) <= width) row = next;
      else {
        if (row) rows.push(row);
        row = word;
        while (measure(row) > width) {
          let length = 1;
          while (measure(row.slice(0, length + 1)) <= width) length += 1;
          rows.push(row.slice(0, length));
          row = row.slice(length);
        }
      }
    }
    if (row) rows.push(row);
    if (rows.length > maxLines) {
      let tail = rows[maxLines - 1];
      while (measure(tail + "...") > width) tail = tail.slice(0, -1);
      rows[maxLines - 1] = tail + "...";
    }
    rows.slice(0, maxLines).forEach((text, index) => {
      page.drawText(text, {x, y: y - index * (size + 4), font, size, color: ink});
    });
  };
}

function drawTrend(page, write, report, field, label, bottom, height) {
  const samples = [report.first, ...report.days.map(day => day.last)]
    .filter(sample => sample[field] != null);
  if (!samples.length) return write(missing, 55, 620);
  const low = Math.min(...samples.map(item => item[field]));
  const high = Math.max(...samples.map(item => item[field]));
  write(`${label}: ${low} to ${high} (observed)`, 55, 620);
  const start = samples[0].timestamp;
  const timeSpan = Math.max(1, samples.at(-1).timestamp - start);
  const points = samples.map(sample => ({
    x: 57 + 475 * (sample.timestamp - start) / timeSpan,
    y: bottom + (high === low ? height / 2 : height * (sample[field] - low) / (high - low)),
  }));
  points.forEach((point, index) => {
    if (index && samples[index].timestamp - samples[index - 1].timestamp <= 86_400_000) {
      page.drawLine({start: points[index - 1], end: point, thickness: 1.1, color: accent});
    }
    if (points.length < 60) page.drawCircle({...point, size: 2, color: accent});
  });
}

export async function renderChronicle(report) {
  const bytes = await readFile(new URL("templates/world-chronicle.pdf", import.meta.url))
    .catch(() => readFile(templatePath));
  const doc = await PDFDocument.load(bytes, {updateMetadata: false});
  // The supplied PDF has a generation-1 catalog. Re-register it so the
  // rewritten cross-reference table resolves the catalog in strict readers.
  const catalogRef = doc.context.trailerInfo.Root;
  if (catalogRef.generationNumber) {
    doc.context.trailerInfo.Root = doc.context.register(doc.catalog);
    doc.context.delete(catalogRef);
  }
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const [cover, ...pages] = doc.getPages();
  // Center the UTC dates over the two lines printed in the cover artwork.
  const dateSize = 8.5;
  for (const [date, center] of [[report.startDate, 421.5], [report.endDate, 510]]) {
    cover.drawText(date, {
      x: center - font.widthOfTextAtSize(date, dateSize) / 2,
      y: 125,
      size: dateSize,
      font,
      color: rgb(0.96, 0.95, 0.89),
    });
  }
  const write = pages.map(page => {
    removePlaceholders(doc, page);
    return textWriter(page, font);
  });
  const {first, last, events} = report;
  const [overview, timeline, citizens, economy, civilization] = write;
  const writeEvents = (writer, items, y) =>
    items.forEach((line, index) => writer(line, 55, y - index * 27, 481, 9, 2));
  const knownBirths = search(events, /\bbirth\b|\bborn\b/i).length;
  const knownDeaths = search(events, /\bdeath\b|\bdied\b/i).length;
  overview(value(last.population), 55, 640);
  overview(change(first.population, last.population), 318, 640);
  overview(missing, 55, 562);
  overview(events.length, 318, 562);
  overview(events.length ? `${knownBirths} / ${knownDeaths} (recorded events)` : missing, 55, 484, 230);
  overview(`${last.tick - first.tick >= 0 ? last.tick - first.tick + " ticks" : missing}`, 318, 484);
  overview(`${report.type[0].toUpperCase() + report.type.slice(1)} report. Observations on ${report.days.length} of ${report.totalDays} UTC days. ` +
    `World days at first and last observation: ${worldDate(first)} to ${worldDate(last)}. ` +
    (report.worldCount > 1 ? "This report covers the most recently observed realm." : "Totals reflect available observations."),
    55, 370, 481, 10, 4);
  writeEvents(overview, lines(events), 210);

  const featured = events.find(event => event.severity?.toUpperCase() === "DANGER") ?? events[0];
  timeline(featured ? `Tick ${featured.tick}` : missing, 49, 630, 100, 9);
  timeline(featured?.title ?? "-", 154, 630, 155, 9);
  timeline(featured?.x != null && featured?.y != null ? `${featured.x}, ${featured.y}` : missing, 319, 630, 112, 9);
  timeline(featured?.severity ?? "-", 439, 630, 105, 9);
  const recent = events.slice(-7);
  writeEvents(timeline, recent.length ? recent.map(eventText) : lines([]), 520);
  if (events.length > recent.length) timeline(`Showing ${recent.length} of ${events.length} recorded events.`, 55, 338);
  writeEvents(timeline, lines(events.filter(event => ["WARNING", "DANGER"].includes(event.severity?.toUpperCase()))), 230);

  drawTrend(pages[2], citizens, report, "population", "Population", 511, 85);
  ["Population", value(first.population), value(last.population), change(first.population, last.population)]
    .forEach((entry, index) => citizens(entry, [49, 229, 339, 449][index], 425, 100, 9));
  writeEvents(citizens, lines(search(events, /born|birth|death|died|citizen|family|marri|relationship/i)), 315);
  citizens(`Structures recorded: ${value(first.structures)} to ${value(last.structures)}. Completed at last observation: ${value(last.completed)}.`, 55, 175, 481, 10, 2);
  writeEvents(citizens, lines(search(events, /build|settle|structure|construction/i), 2), 148);

  drawTrend(pages[3], economy, report, "resources", "Available resource nodes", 526, 70);
  const inventory = Object.entries(last.inventory).sort((a, b) => b[1] - a[1]);
  [inventory[0]?.[0] ?? missing, missing, missing, value(inventory[0]?.[1])]
    .forEach((entry, index) => economy(entry, [49, 199, 319, 439][index], 440, 108, 9));
  if (inventory.length) economy("Largest recorded stock by quantity. Production and consumption totals are unavailable in this feed.", 55, 410, 481, 9);
  writeEvents(economy, lines(search(events, /trad|econom|resource|craft|harvest|stock/i)), 335);
  economy(`Weather at last observation: ${value(last.weather)}.`, 55, 185);
  writeEvents(economy, lines(search(events, /weather|rain|snow|climate|ecolog|storm/i), 2), 161);

  writeEvents(civilization, lines(search(events, /discover|tech|research|invent|knowledge/i)), 620);
  writeEvents(civilization, lines(search(events, /cultur|govern|diplomac|societ|alliance|institution/i)), 485);
  civilization("Causal analysis is unavailable in the observation feed.", 55, 350, 481, 10, 3);
  civilization(`Last observation: tick ${last.tick}, ${worldDate(last)}. Status: ${value(last.state)}. Population: ${value(last.population)}.`,
    55, 155, 481, 10, 3);

  for (const writer of write) writer(`${last.name} | ${report.startDate} - ${report.endDate} UTC`, 42, 27.89, 460, 9);
  return doc.save({useObjectStreams: false});
}

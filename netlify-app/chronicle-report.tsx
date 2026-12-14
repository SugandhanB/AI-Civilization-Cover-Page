import {useEffect, useRef, useState} from "react";
import type {FormEvent} from "react";
import {BookOpen, Download} from "lucide-react";
import type {PDFDocumentProxy} from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

const reportTypes = ["Daily", "Weekly", "Monthly", "Quarterly", "Yearly"];
type Report = {blob: Blob; filename: string};

function PdfPreview({blob}: {blob: Blob}) {
  const [document, setDocument] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState(1);
  const [error, setError] = useState("");
  const [rendering, setRendering] = useState(true);
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let disposed = false;
    let task: ReturnType<typeof import("pdfjs-dist").getDocument> | undefined;
    async function load() {
      const [pdf, data] = await Promise.all([import("pdfjs-dist"), blob.arrayBuffer()]);
      if (disposed) return;
      pdf.GlobalWorkerOptions.workerSrc = workerUrl;
      task = pdf.getDocument({data, isEvalSupported: false, useSystemFonts: true});
      const loaded = await task.promise;
      if (!disposed) setDocument(loaded);
    }
    load().catch(() => {
      if (!disposed) setError("The PDF preview could not open. You can still download the report.");
    });
    return () => {
      disposed = true;
      void task?.destroy().catch(() => {});
    };
  }, [blob]);

  useEffect(() => {
    if (!document || !canvas.current) return;
    const target = canvas.current;
    let disposed = false;
    let task: ReturnType<Awaited<ReturnType<PDFDocumentProxy["getPage"]>>["render"]> | undefined;
    setRendering(true);
    document.getPage(page).then(pdfPage => {
      if (disposed) return;
      const viewport = pdfPage.getViewport({scale: 1.5});
      target.width = viewport.width;
      target.height = viewport.height;
      task = pdfPage.render({canvas: target, viewport});
      return task.promise;
    }).then(() => {
      if (!disposed) setRendering(false);
    }).catch(() => {
      if (!disposed) setError("This page could not render. You can still download the report.");
    });
    return () => {
      disposed = true;
      task?.cancel();
    };
  }, [document, page]);

  if (error) return <p role="alert" className="notice danger">{error}</p>;
  return <div className="chronicle-preview">
    {document && <div className="chronicle-pagination">
      <button className="outline" type="button" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
      <span aria-live="polite">Page {page} of {document.numPages}</span>
      <button className="outline" type="button" disabled={page === document.numPages} onClick={() => setPage(page + 1)}>Next</button>
    </div>}
    {rendering && <p role="status" className="subtle">Loading PDF preview…</p>}
    <canvas ref={canvas} role="img" aria-label={`Chronicle PDF page ${page}`} hidden={rendering}/>
  </div>;
}

export default function ChronicleReport({capturedAt}: {capturedAt?: string}) {
  const [type, setType] = useState("Daily");
  const [selectedDate, setSelectedDate] = useState("");
  const date = selectedDate || (capturedAt && Number.isFinite(Date.parse(capturedAt))
    ? new Date(capturedAt).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10));
  const [report, setReport] = useState<Report>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => request.current?.abort(), []);

  async function generate(event: FormEvent) {
    event.preventDefault();
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setSelectedDate(date);
    setBusy(true);
    setReport(undefined);
    setError("");
    try {
      const query = new URLSearchParams({type: type.toLowerCase(), date});
      const response = await fetch(`/api/chronicle?${query}`, {signal: controller.signal, cache: "no-store"});
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "Could not generate the report. Try again.");
      }
      if (!response.headers.get("Content-Type")?.includes("application/pdf")) {
        throw new Error("The server did not return a PDF.");
      }
      const filename = response.headers.get("Content-Disposition")?.match(/filename="([^"]+)"/)?.[1]
        ?? `aitizen-${type.toLowerCase()}-${date}.pdf`;
      setReport({blob: await response.blob(), filename});
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "Could not generate the report.");
    } finally {
      request.current = undefined;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function downloadPdf() {
    if (!report) return;
    const url = URL.createObjectURL(report.blob);
    const link = window.document.createElement("a");
    link.href = url;
    link.download = report.filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }

  return <article className="panel chronicle">
    <div className="panelhead"><h2><BookOpen size={17}/> World Chronicle</h2></div>
    <form className="chronicle-controls" onSubmit={generate}>
      <label>Report type
        <select value={type} disabled={busy} onChange={event => {
          setType(event.target.value);
          setReport(undefined);
          setError("");
        }}>
          {reportTypes.map(option => <option key={option}>{option}</option>)}
        </select>
      </label>
      <label>Date in period (UTC)
        <input type="date" required min="1970-01-01" max="9998-12-31" value={date} disabled={busy}
          onChange={event => {
            setSelectedDate(event.target.value);
            setReport(undefined);
            setError("");
          }}/>
      </label>
      <button className="outline" type="submit" disabled={busy}>{busy ? "Generating report…" : "Generate Report"}</button>
      {report && <button className="outline" type="button" onClick={downloadPdf}><Download size={15}/> Download PDF</button>}
    </form>
    <p className="subtle">Weeks start on Monday. Reports reflect the simulation data received for the selected period.</p>
    {error && <p role="alert" className="notice danger">{error}</p>}
    {busy && <p role="status" className="subtle">Collecting observations and filling the PDF…</p>}
    {report && <PdfPreview blob={report.blob}/>}
  </article>;
}

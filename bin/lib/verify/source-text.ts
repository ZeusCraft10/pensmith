// bin/lib/verify/source-text.ts — the open-access text Pass 3 checks a
// quotation against.
//
// For a work with a DOI, the PDF links come from OpenAlex first, which needs
// no contact email. When none of them gives text, Unpaywall is asked too, if
// PENSMITH_CONTACT_EMAIL is set (Unpaywall refuses a request without one): it
// often knows another copy. Each link is tried in turn until one gives a PDF.
// A work known by its arXiv ID is read from arXiv's own PDF of it.
//
// A PDF is fetched as bytes, never through the UTF-8 text body, which destroys
// its compressed streams, and never through the HTTP cache, which stores text.
// The link comes from a registry record, not from pensmith, so it is fetched
// as an untrusted URL: the SSRF guard checks it and every redirect hop.
//
// A registry can list for a DOI a PDF that is not the work: another work's
// (a chapter's DOI with an essay's PDF), a page a letter shares with its
// neighbours, or a supplement. Matching a quotation against it would verify
// another work's words as the cited work's, or refuse a real quotation. So
// each PDF's opening is read for the work (pdfIdentity). One that does not
// print its title, or prints it under or within a supplement's or a notice's
// heading (a commentary's "A commentary on" or "Commentary: <title>"), is
// passed over. One that prints its title with an author next to it is the
// work. One in between is kept in case no copy is confirmed: refusing it
// would let a made-up quotation of the work pass as unverifiable, so it is
// still read, and the caller says the PDF was not confirmed.

import { fetch as httpFetch, ResponseTooLargeError, SsrfBlockedError, type SsrfBlockReason } from '../http.js';
import { extractPdfText, isImageOnlyText, MAX_PDF_BYTES, PDF_DOWNLOAD_LIMITS } from '../pdf-text.js';
import { lookupOaPdfs as openAlexPdfs } from '../sources/openalex.js';
import { lookupOaPdfs as unpaywallPdfs } from '../sources/unpaywall.js';
import { contactEmail, unavailableDetail, type OaPdfAnswer } from '../sources/work-record.js';
import { pdfIdentity, type PdfIdentity, type PrintedWork } from '../source-hydrate.js';
import { prepareSource, type QuoteSource } from './quote-match.js';

export type { PrintedWork } from '../source-hydrate.js';

/** Links tried per work, best first. */
const MAX_LINKS = 3;
/** Redirects followed from one link. */
const MAX_REDIRECTS = 5;

/**
 * Content types a PDF is never served as: text/*, JSON and XML. Not the HTTP
 * cache's wider text list, which also names JavaScript, BibTeX and RIS: a
 * real PDF a server labels with one of those is still read.
 */
const TEXT_TYPE = /^\s*(?:text\/|application\/(?:[\w.-]+\+)?(?:json|xml)\b)/i;

/** Whether a response is a PDF: not served as text, and starting with the PDF header. */
function isPdf(bytes: Buffer, contentType: string): boolean {
  return !TEXT_TYPE.test(contentType) && bytes.subarray(0, 1024).includes('%PDF-');
}

/** Why the SSRF guard refused a PDF link, in the words of what it saw. */
const REFUSED: Record<SsrfBlockReason, string> = {
  private_address: 'refused: the link points to a private or local address',
  local_name: 'refused: the link names a host on the local network',
  dns_failed: 'the link\'s host name could not be looked up',
  bad_scheme: 'refused: not an http(s) link',
  invalid_url: 'refused: not an http(s) link',
};

/**
 * The bytes of the PDF at `url`, following redirects, or why there are none.
 * Each hop is a fetch() of its own as an untrusted URL, so the SSRF guard
 * checks every one. The loop is not http.ts fetchFollowingRedirects, which
 * add <url> uses: that one stops at a 304, and here any 3xx that names a
 * location is followed (no conditional request is sent, so a 304 is the
 * host sending the PDF on; stopping there would leave a misquotation
 * unchecked), and the reasons are Pass 3's own.
 */
async function fetchPdf(url: string): Promise<{ bytes: Buffer } | { reason: string }> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    let res;
    try {
      res = await httpFetch(current, {
        source: 'generic',
        purpose: 'document',
        untrusted: true,
        noCache: true,
        // A PDF past the extraction limit is refused while it downloads, and a
        // download that goes on past its total time is stopped.
        ...PDF_DOWNLOAD_LIMITS,
        headers: { accept: 'application/pdf,*/*;q=0.5' },
      });
    } catch (err) {
      if (err instanceof SsrfBlockedError) return { reason: REFUSED[err.reason] };
      if (err instanceof ResponseTooLargeError) return { reason: `the PDF is larger than ${MAX_PDF_BYTES / (1024 * 1024)} MB` };
      return { reason: unavailableDetail(err) };
    }
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers['location'];
      if (!location) return { reason: `HTTP ${res.status} without a location` };
      try {
        current = new URL(location, current).toString();
      } catch {
        return { reason: 'a redirect to an unreadable location' };
      }
      if (!/^https?:/i.test(current)) return { reason: 'a redirect away from http(s)' };
      continue;
    }
    if (res.status !== 200) return { reason: `HTTP ${res.status}` };
    const bytes = res.bodyBytes ?? Buffer.alloc(0);
    const type = res.headers['content-type'] ?? '';
    if (!isPdf(bytes, type)) return { reason: `served ${type.split(';')[0]?.trim() || 'something'} rather than a PDF` };
    return { bytes };
  }
  return { reason: 'too many redirects' };
}

/**
 * A PDF read in this run: its text, the text prepared for matching once a
 * quotation is matched against it, and what its opening shows about each
 * work it was read as.
 */
interface ReadPdf {
  text: string;
  source?: QuoteSource;
  identity: WeakMap<PrintedWork, PdfIdentity>;
}

/**
 * The PDFs read in this run, by link: each read once however many works it
 * is checked as. One that is scanned images, with no text to check, is not
 * kept, so the next quotation of the same work fetches it again.
 */
export type ReadPdfs = Map<string, ReadPdf>;

/**
 * A text found: the PDF link it came from, the copy it was read from ("OA
 * PDF", "arXiv PDF"), and the text prepared for matching. `doubt`: why the
 * PDF could not be confirmed as the work, when it could not.
 */
interface FoundText {
  kind: 'text';
  url: string;
  via: string;
  source: QuoteSource;
  doubt?: string;
}

export type SourceText = FoundText | { kind: 'none'; scanned: boolean; reason: string };

/** What reading a work's links has found so far: the first PDF in doubt, read `via` that copy. */
interface Search {
  doubtful?: { url: string; via: string; pdf: ReadPdf; doubt: string };
}

/**
 * The text of the first PDF among `urls` confirmed as `work`, read `via`
 * that copy, adding why each other link failed to `failures`. The first PDF
 * in doubt is kept in `search`. `refuted`: a PDF was not the work. `seen`
 * holds the PDFs already read in this run, by link; a failed fetch is not
 * kept, so the next quotation of the same work tries again.
 */
async function firstPdfText(
  urls: readonly string[],
  work: PrintedWork,
  seen: ReadPdfs,
  failures: string[],
  search: Search,
  via: string,
): Promise<FoundText | { kind: 'none'; scanned: boolean; refuted: boolean }> {
  let scanned = false;
  let refuted = false;
  for (const url of urls) {
    let read = seen.get(url);
    if (read === undefined) {
      const got = await fetchPdf(url);
      if ('reason' in got) {
        failures.push(`${url}: ${got.reason}`);
        continue;
      }
      let text: string;
      try {
        text = await extractPdfText(got.bytes);
      } catch (err) {
        failures.push(`${url}: the PDF could not be read (${err instanceof Error ? err.message : String(err)})`);
        continue;
      }
      if (isImageOnlyText(text)) {
        scanned = true;
        failures.push(`${url}: the PDF appears to be scanned images, with no text to check`);
        continue;
      }
      read = { text, identity: new WeakMap() };
      seen.set(url, read);
    }
    let identity = read.identity.get(work);
    if (!identity) read.identity.set(work, (identity = pdfIdentity(read.text, work)));
    if (identity.kind === 'refuted') {
      refuted = true;
      failures.push(`${url}: ${identity.why}`);
      continue;
    }
    if (identity.kind === 'confirmed') return { kind: 'text', url, via, source: (read.source ??= prepareSource(read.text)) };
    search.doubtful ??= { url, via, pdf: read, doubt: identity.why };
  }
  return { kind: 'none', scanned, refuted };
}

/** The PDF links a registry's answer lists, noting in `notes` why it lists none. */
function linksFrom(registry: string, a: OaPdfAnswer, notes: string[]): string[] {
  if (a.kind === 'found') {
    if (a.urls.length === 0) notes.push(`${registry} lists no open-access PDF`);
    return a.urls;
  }
  notes.push(a.kind === 'not_found' ? `${registry} does not hold the DOI` : `${registry} did not answer (${a.detail})`);
  return [];
}

/**
 * The text of the first PDF confirmed as `work` (pdfIdentity): its DOI's
 * open-access links (OpenAlex's, then Unpaywall's), then arXiv's PDF of its
 * arXiv ID (`2003.02433`, `cs/0112017`), which a work kept under its arXiv
 * record, and many computer-science papers with no DOI at all, can still be
 * read from. With none confirmed, the first PDF in doubt, with its `doubt`. A
 * PDF that is not `work` is passed over. `seen` holds the PDFs already read
 * in this run, by link. OpenAlex often lists an arXiv preprint's PDF at that
 * same address. A PDF read there is not fetched again, but a link that failed
 * as the DOI's is asked again as the arXiv ID's, so one failed answer does not
 * leave a quotation unchecked. The `reason` of none says, for the DOI and the
 * arXiv ID, why each gave no text.
 */
export async function workText(
  ids: { doi: string | null; arxiv: string | null },
  work: PrintedWork,
  seen: ReadPdfs,
): Promise<SourceText> {
  const reasons: string[] = [];
  const tried = new Set<string>();
  const search: Search = {};
  let scanned = false;
  let refuted = false;
  /** The text of the first of `urls` not tried yet confirmed as `work`, adding why each other failed to `failures`. */
  const read = async (urls: readonly string[], failures: string[]): Promise<FoundText | null> => {
    const fresh = urls.filter((u) => !tried.has(u)).slice(0, MAX_LINKS);
    for (const u of fresh) tried.add(u);
    const got = await firstPdfText(fresh, work, seen, failures, search, 'OA PDF');
    if (got.kind === 'text') return got;
    scanned ||= got.scanned;
    refuted ||= got.refuted;
    return null;
  };
  if (ids.doi) {
    const notes: string[] = [];
    const failures: string[] = [];
    const viaOpenAlex = await read(linksFrom('OpenAlex', await openAlexPdfs(ids.doi), notes), failures);
    if (viaOpenAlex) return viaOpenAlex;
    if (contactEmail()) {
      const viaUnpaywall = await read(linksFrom('Unpaywall', await unpaywallPdfs(ids.doi), notes), failures);
      if (viaUnpaywall) return viaUnpaywall;
    } else {
      notes.push('set PENSMITH_CONTACT_EMAIL so Unpaywall can be asked too');
    }
    const why = [...failures, ...notes].join('; ');
    // Nothing was tried when no registry listed an open-access PDF.
    reasons.push(tried.size === 0 ? `No OA PDF available for DOI ${ids.doi}: ${why}`
      : refuted ? `No open-access PDF that pensmith could confirm is the cited work: ${why}`
      : `PDF fetch/parse failed: ${why}`);
  }
  if (ids.arxiv) {
    // arXiv serves the latest version, or the one the ID names ("2003.02433v2").
    // Not through `read`: a DOI link at this address that failed is asked again.
    const failures: string[] = [];
    const got = await firstPdfText([`https://arxiv.org/pdf/${ids.arxiv}`], work, seen, failures, search, 'arXiv PDF');
    if (got.kind === 'text') return got;
    scanned ||= got.scanned;
    const what = got.refuted ? 'was not taken for the cited work' : 'could not be read';
    if (failures.length > 0) reasons.push(`the arXiv PDF of ${ids.arxiv} ${what}: ${failures.join('; ')}`);
  }
  if (search.doubtful) {
    // Prepared only now: a copy in doubt is matched against only when no copy is confirmed.
    const { url, via, pdf, doubt } = search.doubtful;
    return { kind: 'text', url, via, source: (pdf.source ??= prepareSource(pdf.text)), doubt };
  }
  return { kind: 'none', scanned, reason: reasons.join('; ') };
}

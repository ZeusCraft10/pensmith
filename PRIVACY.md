# Privacy

Pensmith is local-only software. There is no pensmith server, no account, and
no telemetry: no usage analytics, crash reports or remote logging. Your paper
lives in the `.paper/` folder of your project; the shared library index and
logs live in your user data folder. With the Claude Code plugin enabled, its
session-start hook also writes one small file per session there, in `sessions/`
(the session's id and what pensmith's hooks know about the session), in every
project, and removes it a week after it was last written.

Inside Claude Code pensmith calls no model. There a step that needs one (the
outline, a section's plan or draft and the like) is done by your own Claude
session through the plugin's worker agent, so what that step reads (your
assignment and answers, the outline, the sources' metadata, a draft) goes to
Anthropic as part of that session, under the terms of your Claude account.
Pensmith does not see or control that traffic, and its `EGRESS.log` does not
list it.

What pensmith itself sends off your machine is listed below: requests to
scholarly registries, in a terminal to the model provider you configure, and
to the optional checks you turn on. All of them go through one HTTP module (`bin/lib/http.ts`). It
refuses a link that comes from a registry or a page when the link names a
local host (`localhost`, a `.local` or `.internal` name, a name with no dot)
or a private, loopback, link-local or other reserved address, or when the
host's name looks up to one. A direct connection goes to the address that was
checked. Through a proxy, which looks the name up itself, pensmith refuses
what its own lookup sees, and sends the link on when it cannot look the name
up. That lookup counts against the request's time limit: a lookup still
running when the limit passes ends the request, and nothing is sent. The
model endpoint you configure is used as you set it, so a model server
on your own machine works.

## Hosts pensmith contacts

| Host | When | What is sent |
| --- | --- | --- |
| `api.anthropic.com` | In a terminal only: intake clarifying questions, outline, section plans and drafts, the advisory verifier passes, and citation repair | The prompt for that step: your assignment and intake answers, the outline, the metadata of the sources assigned to the section, and the section draft. Needs `ANTHROPIC_API_KEY`. A `baseUrl` set for the provider in `runtime.json` replaces this host; without one, `ANTHROPIC_BASE_URL` does if it is set. Anthropic's SDK also sends headers naming its version, your operating system, CPU architecture and Node.js version. |
| `api.openai.com` | The same steps, only if you configure the OpenAI-compatible provider instead | The same prompts. A `baseUrl` set for the provider (a server such as Ollama on your own machine) replaces this host. |
| `api.openalex.org` | Research, checking citations, Pass 1's retraction cross-check for a cited DOI whose registry record does not show a retraction, Pass 1's lookup of who wrote a cited DOI whose Crossref, DataCite or doi.org record lists no author or editor, and Pass 3, to find the open-access PDF of a quoted source | Search terms from your topic, titles and DOIs. |
| `api.crossref.org` | Research (its search, and the DOI of every work another source found, so the library keeps the registry's own record of it), adding a source, and Pass 1 of the verifier (every cited DOI) | DOIs and title searches. For a PDF you add that prints no DOI or arXiv ID of its own, or whose printed one does not lead to the PDF's own work (the registry has no record of it, cannot be reached, or holds another work), the PDF's title line (a title that wraps is one line; the first line that can be a title, which is the authors' line when the PDF prints that above its title, but not a line made only of an institution's name such as `Department of Physics, University of Somewhere`, though an address with words of its own such as `Institute of Physics, 12 Main street, Somewhere` can be sent; when no work answers to it, a later line that can be a title and is no byline or affiliation, three searches at most; never a line that holds an e-mail address or starts a sidebar's field such as `Keywords:`, and nothing after the title's byline, affiliation or keywords; a byline that prints more than names, such as `Jane Roe on behalf of the ATLAS Collaboration`, is not read as one and can be sent as a line of its own). Lines are chosen by their shape, so when the title is not among the first lines of the page, a line of the abstract can be sent in its place; never the PDF's whole text. A DOI such a PDF prints that no registry holds is also looked up in up to two shorter forms, cut where the extraction ran a web address, a date or a word into it, at this host and the two below. |
| `api.datacite.org` | Pass 1, research (the DOI of a work another source found that Crossref does not hold), and every DOI `pensmith add` looks up (one you give it, one a PDF you add prints or a shorter form cut from it, or the one a web page you add names in its own citation metadata), for a DOI Crossref does not hold (arXiv, Zenodo, figshare and other DataCite DOIs), or when Crossref could not be reached | That DOI. |
| `doi.org` | Pass 1, research (the DOI of a work another source found that neither Crossref nor DataCite holds), and every DOI `pensmith add` looks up (one you give it, one a PDF you add prints or a shorter form cut from it, or the one a web page you add names in its own citation metadata), for a DOI neither Crossref nor DataCite holds, or when Crossref or DataCite could not be reached; and re-checking how fresh an earlier verification is | `GET https://doi.org/<doi>` asking for the work's citation metadata. doi.org redirects that request to the DOI's registration agency, and pensmith follows only to the agencies' metadata services: `api.crossref.org`, `data.crosscite.org` and `api.datacite.org` (DataCite), `japanlinkcenter.org` (JaLC), `data.medra.org` (mEDRA) and `ra.publications.europa.eu` (the EU Publications Office), over https only. Freshness re-checks send `HEAD https://doi.org/<doi>`. DOIs written as `dx.doi.org` links are normalised to this host. |
| `export.arxiv.org` | Research, adding a source by its arXiv ID (or a PDF that prints one) or by a DOI arXiv registers (`10.48550/arXiv.*`), whether you give it or a page or a PDF you add names it, and Pass 1 for a source cited by its arXiv ID | Search terms and arXiv IDs. At most one request every three seconds, as arXiv asks. |
| `eutils.ncbi.nlm.nih.gov` | Research (PubMed), and Pass 1 for a source cited by its PubMed ID | Search terms and PubMed IDs. |
| `openlibrary.org` | Pass 1, for a book cited by its ISBN | That ISBN. |
| `api.semanticscholar.org` | Research | Search terms, and your Semantic Scholar key if you set one. |
| `api.unpaywall.org` | Pass 3 of the verifier, to find open-access text for a quoted source when OpenAlex lists no PDF of it that can be read, only when `PENSMITH_CONTACT_EMAIL` is set | DOIs and your contact email (Unpaywall requires one). |
| Publisher and repository hosts | Pass 3 (the open-access PDF an OpenAlex or Unpaywall record points to, the arXiv PDF of a source known by its arXiv ID at `arxiv.org`, and the redirects it follows from there) and `pensmith add <url>` (the page, and the redirects it follows from there) | A plain download request for that URL. Links to private or local addresses are refused. |
| `html.duckduckgo.com` | The plagiarism check during `pensmith done` | Up to ten phrases of up to eight words, one per paragraph, each searched as an exact quoted phrase. A search DuckDuckGo blocks or does not answer is reported as not checked. |
| `api.gptzero.me` | The AI-likelihood score during `pensmith done`, only with `GPTZERO_API_KEY` set and your consent: asked once per paper, at a terminal (default no) or in Claude Code's question dialog (`Do not send` first), or given with `pensmith done --score` in a terminal (refused inside Claude Code), and kept in `.paper/config.toml`. `--yolo` never gives it, and `--no-score` skips the score | Your paper text, cut to 50 KB. |

The plugin's manifest (`plugin.json`) lists the hosts this table names under
`network.hosts`, so `claude plugin validate` and anyone reading the manifest
can see them. That list allows and blocks nothing. It cannot name the
publisher and repository hosts of an open-access PDF, the host of a page you
add by its URL, or a model endpoint you configure yourself.

Each paper keeps a list of the requests pensmith made for it, in
`.paper/EGRESS.log`. A line holds the time, the host, the method, whether the
request was sent or refused, whether pensmith was running live or offline,
what it was for (a model, a registry, the web search, the detector, or a PDF
or page that a record or you named) and the command that made it. Nothing
else of a request is written: not the rest of
its address, not a header, not what was sent or what came back. A request
whose line cannot be written is not sent.

Each paper also keeps a list of the steps pensmith handed out for it, in
`.paper/ACTIONS.log`. A line holds the time, whether the step was asked for
inside Claude Code or in a terminal, the step (a command and its arguments, or
the kind of stop) and the folder name of the section it is about. A decision
handed out to you as a question writes a line that names only which decision
was asked (`{"type":"gate","id":"export"}`), never the question's words. It also
says whether a model provider's API key variable was set, and never the
value of the key. Work handed to a model, such as drafting a section, writes
lines of its own, inside Claude Code and in a terminal alike: one each time
the work is handed out (the work's id, the kind of work and which attempt it
is), and one when an answer to it is handed in, which says whether the answer
was accepted, refused, or not used because the paper changed under it, how
many problems a refused answer had, and for an accepted answer a hash of the
request it answered. No text of the paper, no word of an answer and no
message is written there.

Each paper also keeps a list of the approvals it was given, in
`.paper/APPROVALS.log`: an approved outline, a chosen search scope, the
sources kept, an applied citation repair, a confirmed export, a retracted source
you kept by answering in Claude Code's question dialog, and a consent to send
the text to GPTZero given to the kept question, in that dialog or with
`gate answer <ref> send` in a terminal (a refusal leaves no line).
A line also
holds a hash of what was approved (the outline's sections, the intake a search
scope was chosen for, the works the library held once the sources were kept,
the draft a citation repair wrote,
or the exported draft). Inside Claude Code the plugin's capture hook keeps the
question's reference, a hash of the question and your answer (the option you
chose, or what you typed to name a scope, by its number or label, or the
sources, by their ids or `all` or `none`, or, to keep a retracted source, your
answer beginning `keep because`) in the session's file in pensmith's
data folder, which is removed a week after it was last written. A line holds
the time, which decision it was, the options chosen (the engine's own words
for them, such as `approve`, `scope 2` or a source's citation key) and how the
answer was given: in the question's dialog, at a terminal's prompt, on a
command line, by a `--yolo` you typed, or relayed by Claude when nothing could
confirm it. No text of the paper and no message is written there. An approval
whose line cannot be written is not applied.

When `PENSMITH_CONTACT_EMAIL` is set, it goes only to the registries whose
polite-use policies ask for a contact address: `api.crossref.org`,
`api.openalex.org`, `api.unpaywall.org` and `eutils.ncbi.nlm.nih.gov`, in the
`User-Agent` header, and to Crossref and OpenAlex also as a `mailto`
parameter and to Unpaywall as an `email` parameter. Every other host gets a
`User-Agent` of `pensmith/<version>` and nothing else identifying: the other
registries, publisher and repository hosts, pages you add, DuckDuckGo,
GPTZero and the model provider. It is not stored or logged. When it is not
set, nothing identifying is sent.

Pensmith does not contact Zotero itself. It only reads your Claude Code
config to see whether a Zotero MCP server is set up there.

## Personal information

- Text you give pensmith (the assignment, your answers, your notes and drafts)
  reaches a model: in a terminal it is sent to the model provider as part of
  the prompts above, and inside Claude Code your own session reads it.
- Intake has an opt-in `--pii-redact` flag. With it, pensmith redacts these
  kinds of personal detail in the assignment and in the saved intake answers:
  email addresses, phone numbers, US social security numbers, labelled ID
  numbers, personal names, full dates, IP addresses and IBAN bank account
  numbers. Anything else is stored and sent as written. This is best effort:
  it reads the shapes described below and no others, so a detail written in
  another shape, or run together with other digits, can be sent as written,
  and it is not a promise that no personal detail reaches the model. Check the
  assignment yourself for anything that must stay out. The unredacted
  assignment is kept in `.paper/INTAKE.raw.local`, which the repository's
  `.gitignore` excludes. Intake reports what it redacted by kind and count
  only, never the values, since in Claude Code the command's output is read by
  the model; a tag stands for what pensmith read, which can include a digit or
  two beside the detail (a year after a phone number), so the count is a count
  of tags. It is not a filter on every later prompt.
  What each kind covers, and what it does not:
  - Phone numbers: North American numbers, and numbers written with a `+` and
    a country code, with an exit prefix (`00`, or `011` when a country code
    follows it) and a country code, or with a leading `0`, of 10 to 15 digits
    (not counting an exit prefix; 13 at most for a number written in groups) in
    groups split by one space or one dash (`020 7946 0958`, `+44 20 7946 0958`, `0044 20 7946 0958`,
    `+33 1 23 45 67 89`, `0033 1 23 45 67 89`). Not read: a `+` or `0`
    number with two spaces, a tab, a line break or a no-break space between its
    groups (a North American number may have a tab, a line break or a no-break
    space between its groups, but not two spaces), a number with dots in it
    unless it is North American, a number with no leading `0` and
    no `+`, a `+` or `0` number glued to the word before it with no space
    (`tel.` and the number), a bracketed `(0)` glued to a country code written
    with an exit prefix, and card numbers (a dotted
    number of another country or a card number written without spaces can be
    redacted in part as another kind). A second number written right
    after the first is read as a number of its own, and digits that follow a
    number are left out of it when they would make it longer than a phone
    number can be, but the cut is made by the shape of the digits: where two
    numbers run together, a part of one can stay in the text, and digits
    written right after a number (a year, a count) can be redacted with it or
    stay. Other digits that look like a phone number are redacted too (an ISBN
    of ten digits written with no hyphens and starting with `0`; the digits
    after a DOI's slash).
  - Labelled ID numbers: a number of 6 to 12 letters and digits (with at least
    one digit), or digits in groups such as `943 476 5919`, right after
    `student` (or `student id`), `passport` or `NHS` in any case, or `ID`,
    `Id` or `id`, with or without `number`, `no.` or `num.`, and with a space,
    a colon or `#` before the number. The number is redacted and the label
    stays. Two groups that are both years
    (`student 2023 2024`) are not a number, and `id` after `run`, `section`,
    `action` or `session` (`run id abc12345`) is pensmith's own identifier and
    not a label. A student, passport or account number with no such label is
    not recognised.
  - Personal names: two or three capitalised words, in any script that has
    capitals, with accents, an apostrophe (`O'Brien`), a prefixed capital
    (`McDonald`) or a middle initial (`Jane Q. Smith`); two or three words in
    capitals (`JANE SMITH`); or a title (`Prof.`, `Dr`, `Mr`, `Mrs`, `Ms`,
    `Mx`, `Miss`, with or without the dot) and one to three names, where the
    title is enough: `Mrs Field` and `Dr. West` are redacted though Field and
    West are also ordinary words. A first name or a surname on its own, an
    initial and a surname (`J. Smith`, unless a title comes first), a name
    with a lowercase particle between its words (`van`, `de`), and a name in a
    script without capitals are not recognised. Other capitalised words that
    sit together can be redacted as a name, a street name or a heading in
    capitals or an acronym pair (`UK GDP`, `HTTP GET`) for one, unless
    pensmith knows each word is not a name (`Related Work`, `DUE DATE`,
    `LEARNING OUTCOMES`).
  - Full dates: `2024-03-15`, `03/15/2024` (month first), `15.03.2024`,
    `12 March 2004` and `March 12, 2004`. A date with the day first and
    slashes or dashes (`17/05/1990`), a date with a two-digit year, and a month
    and a year with no day are not redacted.
  - Social security numbers are the dashed form `123-45-6789`, and IP
    addresses are IPv4 only. An IBAN is read when it is written with no
    spaces; one written in groups of four is not read as an IBAN, and part of
    it can be redacted as something else.
- The session log (`.paper/SESSION.log`) redacts API keys and the same kinds
  of personal detail, by the same rules and with the same limits, before
  anything is written.
- API keys are read from environment variables. Pensmith never writes their
  values to disk or to logs; config files store only the variable names.

## The humanizer and the AI-likelihood score

The humanizer is a Claude Code skill you install yourself. In this alpha,
`pensmith done` does not run it. The AI-likelihood score is shown only for
your own information: it says nothing certain about what any detector will
decide, and pensmith does not try to change that outcome.

## Exported documents

Exported files carry no pensmith metadata, footer or fingerprint.

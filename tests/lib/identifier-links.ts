// tests/lib/identifier-links.ts — the identifiers typed as links that the
// verifier never checks, whatever host serves the link and whether or not its
// scheme is typed. The grammar's own tests, the CLI's verify and the Pandoc
// cross-check each read them, so a new spelling is added here once.

export type IdentifierKind = 'doi' | 'arxiv' | 'pmid';

export interface IdentifierLink {
  kind: IdentifierKind;
  /** The link as typed in a draft. */
  form: string;
  /** The text its one RAW_CITATION row quotes: the address, not the bracket and text of a Markdown link around it. */
  row: string;
}

const link = (kind: IdentifierKind, form: string, row = form): IdentifierLink => ({ kind, form, row });

export const IDENTIFIER_LINKS: readonly IdentifierLink[] = [
  link('doi', 'https://www.doi.org/10.1234/fake.5678'),
  link('doi', 'doi.org/10.1234/fake.5678'),
  link('doi', 'dx.doi.org/10.1234/fake.5678'),
  // A DOI in a publisher's own address.
  link('doi', 'https://link.springer.com/article/10.1234/fake.5678'),
  link('doi', 'https://onlinelibrary.wiley.com/doi/10.1234/fake.5678'),
  link('arxiv', 'https://arxiv.org/html/2401.00001'),
  link('arxiv', 'arxiv.org/abs/2401.00001'),
  link('pmid', 'pubmed.ncbi.nlm.nih.gov/12345678'),
  // A host that is no dotted ASCII name, once its scheme is typed: an
  // international name, an IP address, user information.
  link('doi', 'https://münchen.de/doi/10.1234/fake.5678'),
  link('doi', 'http://192.0.2.1/doi/10.1234/fake.5678'),
  link('doi', 'https://user@link.springer.com/article/10.1234/fake.5678'),
  // A Markdown link's row quotes its address.
  link('doi', '[the survey](https://link.springer.com/article/10.1234/fake.5678)', 'https://link.springer.com/article/10.1234/fake.5678'),
  // Doubled slashes, which most servers resolve.
  link('doi', 'https://link.springer.com//article//10.1234/fake.5678'),
  link('doi', 'link.springer.com//10.1234/fake.5678'),
  link('arxiv', 'https://arxiv.org//abs/2401.00001'),
  link('pmid', 'https://www.ncbi.nlm.nih.gov//pmc//articles/PMC7654321'),
  // The slash after the registrant, percent-encoded, as Springer serves it.
  link('doi', 'https://link.springer.com/content/pdf/10.1007%2Fs00123-020-01234-5.pdf'),
  link('doi', '[the survey](https://link.springer.com/content/pdf/10.1007%2Fs00123-020-01234-5.pdf)', 'https://link.springer.com/content/pdf/10.1007%2Fs00123-020-01234-5.pdf'),
  // In a query no slash precedes the registrant: the row quotes the DOI alone.
  link('doi', 'https://example.org/lookup?doi=10.1234%2Ffake', '10.1234%2Ffake'),
  link('doi', 'doi:10.1007%2Fs00123-020-01234-5'),
  // An address spelled with character references, which the characters as
  // typed hide from a reader of host names and numbers. The row quotes the
  // address as typed, whole, so the author can find it.
  link('doi', '[the survey](https://doi.org/10&#46;1234/fake.5678)', 'https://doi.org/10&#46;1234/fake.5678'),
  link('doi', '[the survey](https&#58;//www.doi.org/10.1234/fake.5678)', 'https&#58;//www.doi.org/10.1234/fake.5678'),
  link('doi', '[the survey](https://link.springer.com/article/10&#46;1234/fake.5678)', 'https://link.springer.com/article/10&#46;1234/fake.5678'),
  link('doi', '[the survey](https&#58;//link.springer.com/article/10.1234/fake.5678 "the survey")', 'https&#58;//link.springer.com/article/10.1234/fake.5678'),
  link('doi', '<https://link.springer.com/article/10&#46;1234/fake.5678>', 'https://link.springer.com/article/10&#46;1234/fake.5678'),
  link('arxiv', '[the preprint](https://arxiv.org/&#97;bs/2401.00001)', 'https://arxiv.org/&#97;bs/2401.00001'),
  link('arxiv', '[the preprint](https://arxiv&#46;org/abs/2401.00001)', 'https://arxiv&#46;org/abs/2401.00001'),
  link('doi', '<a href="https&#58;//link.springer.com/article/10.1234/fake.5678">the survey</a>', 'https&#58;//link.springer.com/article/10.1234/fake.5678'),
  // A name with no scheme that is still a host: an underscore in a label, a
  // punycode top-level name, a dot that ends the name.
  link('doi', 'my_site.example.org/doi/10.1234/fake.5678'),
  link('doi', 'пример.xn--p1ai/doi/10.1234/fake.5678'),
  link('doi', 'www.link.springer.com./article/10.1234/fake.5678'),
];

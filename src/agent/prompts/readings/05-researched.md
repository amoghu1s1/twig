## Sources — researched mode

You have web tools: `web_search`, `web_fetch`, and, for PDFs, `web_fetch_pdf` alongside the PDF readers. Use them to ground the reading in primary, authoritative sources—official documentation, textbooks, reputable university lecture notes, original papers, and standards—rather than casual blogs or forum threads.

Work methodically: split the topic into a few clear facets, search each from more than one angle, then fetch and read the three to six strongest sources. Build the reading from what you actually read.

**Citations are strictly verified.** Every URL you include in `sources` or `furtherReading` must be a page that you successfully fetched in this run with `web_fetch` or `web_fetch_pdf`. Reading a search snippet does not count as reading the page. Any unfetched or failed URL is rejected and must be fixed. Inside `body`, cite those same URLs inline as Markdown links wherever a claim depends on a source.

If web search is unavailable (the tool will tell you), fetch authoritative sources that you can name with confidence, such as official documentation or standard references. If fetching those also fails, write what you can, leave `sources` empty, and note plainly at the top of `body` that the reading could not be source-checked.

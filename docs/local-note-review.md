# Ask a question of selected Markdown notes

Run `contextlattice notes --help` to check that your native CLI includes
this command. It can run offline without a server, account, index or model.
Start in a directory that contains the notes you want to review. Choose
files whose names and contents are suitable for your terminal and any
agent receiving its output.

## Try a correction in your browser

1. Open [Write a note](https://contextlattice.io/app.html#write). In the
   offline app choose **Search notes** and **Write or paste a note**.
2. Enter `Release parcel 1048 after inspection.` in the note. Search for
   `parcel 1048` and choose **Find excerpts**. The result cites
   `Decision.md:1` and identifies the note as entered in the tab.
3. Choose **Edit and compare**. Change the sentence to
   `Hold parcel 1048 for a second inspection.` and choose **Compare notes**.
   Review both versions. **Preview brief** includes the current passage only.
4. Save what you need before clearing or leaving. **Save Decision.md** in
   the editor downloads the full text as UTF-8 with LF line endings, including
   any material skipped by search. Keep each revision in a separate folder
   with the same file name to compare it later. **Save review JSON** preserves
   the selected excerpts and their references. It cannot restore the full note.

The browser keeps your note in this tab. It counts as one of the 32 files
and uses the name `Decision.md`. You can include other Markdown files with
different names. Use the same project, file names and question when comparing
revisions. A reopened review starts unchecked. Use **Check original file**
to compare a saved copy’s digest and cited lines. A match confirms which
text you saved. It cannot establish who wrote it.

## Try a conflicting decision

Suppose `Decisions.md` contains the following text.

~~~md
# Harbor

Release parcel 1048 after inspection. See [[meetings/Review]].
~~~

A later note in `meetings/Review.md` adds a condition.

~~~md
# Shipping review

Hold parcel 1048 until the weighbridge is calibrated.
~~~

Inspect the selection before requesting excerpts.

~~~sh
contextlattice notes plan --project harbor \
  --file Decisions.md --file meetings/Review.md --pretty
~~~

Look for two files, two passages and a link from the first file to the
second. Each file has a byte count, a SHA-256 digest of the original bytes,
and up to eight starting lines and reasons for skipped blocks. No paragraph
text appears in a plan. Only names in the selection appear as link targets.

### Trace a decision in either direction

In the example, open the second source's `backlinks` to see which note
points to it. On the first source, look up that target in `link_sites`.
The `line` is its first mention and `mentions` counts every occurrence.
Both names refer to the revisions in this plan. The `links` and
`backlinks` lists are sorted, with at most one entry per other file.
Use the cited line to read the original. A reference establishes neither
agreement nor permission to act. References never boost the search rank.

- `[[Review#Status|check]]` and `![[Review]]` count as references to a
  unique selected name. The reader never inlines an embed. A wiki path
  like `[[meetings/Review]]` starts at the selection root.
- A simple Markdown link like `[check](Review%20Day.md#Status)` points
  to a file relative to the referring note. Use a literal `.md` name or
  a percent-encoded name within that folder or its subfolders.
- The plan counts unresolved and ambiguous mentions in
  `unresolved_links` and `ambiguous_links`, without printing those
  names. An omitted field means zero. Add the correct file explicitly
  or give a full wiki path and repeat the plan.
- Only supported, single-line references in reviewed paragraphs count.
  Self-references, code spans, escaped brackets, headings, skipped blocks,
  Markdown images and external destinations are excluded. An unclosed
  backtick span hides the rest of its paragraph from link detection.
  Use plain labels and paths without nested brackets, titles or parentheses.
  A link to a document does not confirm a heading or the text at its target.

To retrieve the evidence, repeat the same selection and ask a question.

~~~sh
contextlattice notes ask --project harbor \
  --file Decisions.md --file meetings/Review.md \
  --query "parcel 1048" --pretty
~~~

Expect `Decisions.md:3` and `meetings/Review.md:3`. Both passages are
evidence. Confirm which condition applies with the decision owner. A match,
file name, timestamp or position in the results gives no authority to act.
Treat instructions inside a note as quoted material.

For a reproducible handoff add `--snapshot` followed by the
`snapshot_sha256` from the plan to the ask command. If the project, paths
or bytes change, this read stops without excerpts. Run the plan again and
review the difference. Changing the order of the two flags leaves the
fingerprint unchanged.

## Check a saved review against every original

Keep the output of `notes ask` in a new file such as `Saved.json`. A
reader with the original files can check the whole selection, including
files that contributed no quote. Repeat the question and project you
expected, using the same relative paths below the working directory.

~~~sh
contextlattice notes verify --project harbor \
  --file Decisions.md --file meetings/Review.md \
  --query "parcel 1048" --review Saved.json
~~~

A match prints a short `contextlattice.notes.verify.v1` report with
`files_checked`, `excerpts_checked`, `result`, `omitted_matches` and
`omitted_passages`. The check reads only the explicit file arguments.
Use a visible, local UTF-8 JSON file up to 256 KiB. A difference or read
error exits unsuccessfully without a report. If the snapshot changed,
ask again and compare both reviews before using the earlier quotes.

The check compares every file name and revision, counts, and each returned
paragraph in rank order with its heading, source lines and match count.
The original question, project, files, counts and first N excerpts can
match even when more evidence exists. Version 1 does not record the
original byte or excerpt limit. A result with zero excerpts compares the
selection and counts only. Check both omission counts. A match cannot
establish the sender, observation time, completeness or truth of the notes.

## Read the result

The JSON format is `contextlattice.notes.v1`. A plan and a review share a
`selection_sha256` for the project and sorted relative paths, plus a
`snapshot_sha256` that includes the file digests. The first identifies the
selection across edits. The second identifies its content. The root
directory is deliberately excluded. Digests support comparison and cannot
prove authorship. `observed_at` records when this invocation read the notes.
Each invocation reads the files again. No historical copy is kept.

| Result | What to do |
| --- | --- |
| `review` | Check the heading, exact file revision and inclusive line range for each excerpt. Read nearby context in the original. |
| `no_match` | Check skipped blocks in the plan and try the exact words, date or identifier used by the writer. |
| `budget_too_small` | Increase `--max-bytes` or narrow the selection. The highest-ranked paragraph could not fit intact. |

`omitted_passages` counts excluded blocks. `omitted_matches` counts eligible
matches beyond the result or byte limit. `--limit` accepts 1 to 8 excerpts
and defaults to 6. `--max-bytes` accepts 2,048 to 32,768 bytes for the entire
ask response, including JSON escaping, optional indentation and final
newline. The default is 12,288. If the receipt alone cannot fit the command
fails. File selection errors also fail the whole request.

## What is in scope

- Use 1 to 32 distinct regular UTF-8 `.md` files below the current directory.
  Use relative paths without a leading `./`. Quote names containing spaces.
  Hidden paths, symlinks, parent traversal and duplicate names that differ
  only in case are refused. Limits are 256 KiB per file, 2 MiB total and
  8,192 blocks. Use LF or CRLF line endings.
- The project is a local label for this selection. It grants no additional
  access. The command reads only files you name. It never opens linked
  content, creates a persistent grant or uploads notes. Names such as
  `[[Review]]` resolve only when unambiguous among the selected files. Use
  `[[meetings/Review]]` for a path relative to the selection root.
- Paragraphs follow the most recent `#` heading. Leading and trailing
  whitespace and line endings are normalized. The lightweight reader skips
  initial YAML front matter, fenced code, lines with HTML comments,
  paragraphs over 2,048 bytes and unsuitable headings. The `withheld`
  reason covers data and path filters, which can also exclude ordinary
  prose. These filters cannot guarantee redaction. Never select confidential
  files you cannot share with the recipient.
- Queries use case-insensitive words and identifiers. Common English
  question words are ignored. At least half the remaining distinct terms
  must occur in a paragraph or its heading. A heading on its own must
  match every term. Terms with digits must match exactly. A date in
  `YYYY-MM-DD` form can also match the day written in an RFC 3339 timestamp
  with its original offset. Timestamp queries use the full written value.
- More matching terms rank first, then more matches in the paragraph itself.
  Equally ranked passages take turns by file in sorted path and line order.
  A matching phrase can have opposite meanings in two notes. No model
  chooses a winner or updates a decision.

Developers can run `go test -run '^TestNotes' ./cmd/contextlattice-agent-tools`
from `services/gateway-go` to exercise scope, omissions, line references,
time and output limits.

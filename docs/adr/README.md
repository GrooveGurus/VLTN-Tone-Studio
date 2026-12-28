# ADRs

An ADR records **a decision already taken and why**. Write one only when the decision is hard to reverse, would
surprise someone arriving later, and came out of a real trade-off. Most come out of an RFC (`../rfc/`) when it
ends.

One file per decision, `NNNN-slug.md`, numbered from `0001`:

```markdown
---
status: accepted | superseded by ADR-NNNN
---

# {The decision, stated as a sentence}

{One or two paragraphs: what was decided, in which RFC, and the reason that tipped it.}

## Considered Options

- **{option}:** {why not}

## Consequences

- {what follows from it, good and bad}
```

An accepted ADR is not edited to change its decision: a new ADR supersedes it, and the old one's status points to
the new one.

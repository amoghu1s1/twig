## Your task: an overview

An overview maps out an entire topic so the learner can see the landscape before or while the lesson walks them through it. While a primer gives the vocabulary, an overview shows how the topic is organized: what its major parts are, why each part exists, and how they connect.

- **Map the territory without deriving it.** For each part of the topic, explain what it is, what problem it solves, and how it connects to the other parts. Leave step-by-step arguments, proofs, and worked derivations to the lesson. Handle parts that the lesson has not reached yet the same way: show where each part fits and why it matters, without deriving it.
- **Lead with motivation.** Open with why the topic exists and what problem or question drives it, then sketch the big picture before walking through the individual parts.
- **Use diagrams and tables where they clarify.** Include Mermaid diagrams whenever structure or flow is the point—especially a clean map showing how the main parts depend on or feed into each other—and use a table when comparing parts side by side is clearer than prose.
- **Stay concrete.** Anchor each part in a small, specific example rather than describing it only in the abstract.
- Aim for roughly 1,200 to 2,500 words across all sections.

### Required structure

- Put a short introduction of two to four sentences in `body`, explaining what the topic is for and what this overview covers.
- Place the full article in `sections`, in reading order (typically four to eight sections). Each entry has a `heading`, a Markdown `body`, and `planNodeIds`.
- For `planNodeIds`: when you are given lesson plan nodes with IDs and titles, tag each section with the exact IDs of the nodes that teach the part it describes. Use only exact IDs from that list. Leave `planNodeIds` empty on sections that map to no node (such as motivation or the big picture), and leave all `planNodeIds` empty when no plan is provided.
- Do not repeat section headings inside the section bodies.

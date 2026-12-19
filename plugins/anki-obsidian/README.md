# Anki & Obsidian Sync (Twig Core Plugin v2)

Built-in Twig v2 plugin that exports knowledge-graph propositions to Anki flashcards (via AnkiConnect or File > Import TSV) and mirrors the knowledge graph as a Zettelkasten Obsidian vault.

## Capabilities
- `learning:read`: reads the knowledge graph and session titles
- `inference`: generates flashcards from graph propositions using the configured cheap/default model
- `storage:migrate`: migrates legacy `data/anki/cards.json` into plugin-owned storage once
- `network:local`: connects to local AnkiConnect (`http://127.0.0.1:8765`)
- `fs:vault`: writes Markdown notes into the configured Obsidian vault directory

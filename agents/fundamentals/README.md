# fundamentals

This folder holds configuration for a Stream Agent. Sync it with Stream by running
`getstream agents sync fundamentals`.

- `agent.yaml`: general configuration, including the models used.

Add `instructions.md` for the system prompt, `guardrail.md` for a policy screening what may
be asked, `skills/` with one markdown file or folder per skill, `knowledge/` with text files the agent
may look things up in, and `simulations/` with conversations to put the agent through.
`getstream agents init <name> --template voice` writes them all with examples.

`../agent.schema.json` describes agent.yaml for editors that complete against a
schema; the file points at it on its first line.

# desk

This directory holds configuration for a Stream Agent. Sync it with Stream by running
`getstream agents sync desk`.

- `agent.yaml`: general configuration, including the models used.
- `instructions.md`: the system prompt.
- `guardrail.md`: a policy screening what may be asked. Frontmatter says how a turn is
  judged; the prose is the policy. Remove the file to answer every turn.
- `skills/`: one markdown file per skill, or a folder per skill holding a `SKILL.md` and the
  files it comes with. Must include `description` in frontmatter. A text
  agent's llm loads a skill itself when it needs one; there is no subagent to name.
- `knowledge/`: text files the agent may look things up in. URLs in `knowledge/urls.yaml`
  can also be used as knowledge.
- `simulations/`: conversations to put the agent through, each file a list of them with a
  scenario and what has to be true at the end. Together they are the whole of the agent's
  simulations: one taken out is deleted on the next sync. Run them with
  `getstream agents simulate desk`, or from the Stream Dashboard.

A key nobody knows, in `agent.yaml`, `guardrail.md`, a skill's frontmatter or a simulation,
is refused. A key left out of `agent.yaml` keeps whatever is stored, so a model chosen in the
dashboard survives a sync that says nothing about it.

The schemas under `../` describe the yaml files for editors that complete
against a schema; each file points at its schema on its first line.

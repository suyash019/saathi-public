# Privacy and demo scope

Use the supplied fictional family or create synthetic records. Saathi is a demonstration of care coordination. It has not been clinically validated or approved for real patient information.

## The local visit

- The demo launcher starts a loopback server and creates a new temporary data directory for each run. It ignores the local environment file, selects the mock language model and uses local embeddings. [Launcher](../scripts/local-visit.js)
- Within a browser profile, Parent and Carer share the same fictional family. Each adult has a separate chat. A new browser profile creates a different visit. The optional linked rehearsal shares one seeded family between browsers. [Visit tests](../tests/family/private-demo.test.js)
- Uploaded document files are encrypted. The SQLite database contains readable structured records and extracted text. The demo directory can persist after the process exits.
- The demo can record that an update was created or a reminder was given. Neither establishes that another person read the update or that a medicine was taken.

## Optional integrations

A separately configured server can call a language model, use an embeddings service, send schedule notifications or authenticate with Google. These paths can transmit data to their configured providers. Keep credentials and databases outside Git and use synthetic data for these workflows too. [Configuration options](../.env.example)

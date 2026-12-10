# Notice

This repository is a fork of [Oh My Pi](https://github.com/can1357/oh-my-pi) (`omp`), maintained by
[thesiclab](https://github.com/thesiclab). It is not affiliated with or endorsed by the Oh My Pi authors.
"Oh My Pi" and "omp" are names of the upstream project.

Oh My Pi is itself a fork of [Pi](https://github.com/badlogic/pi-mono) by Mario Zechner.

## Licenses

- The upstream code is under the MIT License. See [LICENSE](LICENSE). Copyright (c) 2025 Mario Zechner,
  (c) 2025-2026 Can Bölük, (c) 2026 Stencil Labs, Inc.
- Each package and crate keeps its own LICENSE file. Third-party notices stay where upstream put them:
  - [packages/coding-agent/THIRD-PARTY-NOTICES.txt](packages/coding-agent/THIRD-PARTY-NOTICES.txt)
  - [packages/natives/THIRD-PARTY-NOTICES.txt](packages/natives/THIRD-PARTY-NOTICES.txt)
  - [python/robomp/THIRD-PARTY-NOTICES.txt](python/robomp/THIRD-PARTY-NOTICES.txt)
  - [crates/shell/NOTICE](crates/shell/NOTICE)
  - [packages/coding-agent/src/markit/NOTICE](packages/coding-agent/src/markit/NOTICE)
- Trailcam bundles the MIT adapter derived from [Essence](https://github.com/thesiclab/essence)'s `adapters/omp/essence-hooks.ts`, relicensed by its author. The rest of Essence is a separate AGPL-3.0-or-later package.

Trailcam does not ship Gemma or Gemini tokenizer data; Gemma/Gemini models are counted with o200k_base as an estimate.

## Rule for changes in this fork

Preserve upstream licenses, notices, and copyright lines for material this fork ships. Remove
notices specific to material that is removed. Changes made in this fork are marked in the commit history.

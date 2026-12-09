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
- Gemma is provided under and subject to the Gemma Terms of Use found at gemma.ai/resources/terms.
  The Gemma 3 tokenizer data is embedded in `crates/natives/data/gemma3.bin.zst`; see
  [gemma3-NOTICE.txt](crates/natives/data/gemma3-NOTICE.txt) and
  [gemma3-TERMS.txt](crates/natives/data/gemma3-TERMS.txt). The Gemma 4 tokenizer data is under Apache-2.0.

## Rule for changes in this fork

Never remove or edit a LICENSE, NOTICE or THIRD-PARTY-NOTICES file, or a copyright line, that came from
upstream. Changes made in this fork are marked in the commit history.

# Third-party material

This file lists the material in and around this repository that was not written for it, with the licence each item states and the place where that was read. It was made on 24 December 2026. It repeats what each item's own terms say. It is not legal advice and it draws no legal conclusion.

*Confirmed* means that the licence was read in the item itself or on its publisher's own page. *Open* means that it could not be confirmed there, or that something still has to be decided. "SPDX" names are the short licence names from [spdx.org/licenses](https://spdx.org/licenses/).

## Open

1. **Three speech clips** (`test/fixtures/*.wav`): may clips made with the built-in macOS voices be in a public repository? See [The speech clips](#the-speech-clips).
2. **The default speech model** (`onnx-community/whisper-base_timestamped`): under which licence is this converted copy published? Its page states none. See [Fetched when the tool runs](#fetched-when-the-tool-runs).
3. **The 2016 prototype**: who holds the rights in it, and does any of its code remain here? See [The 2016 prototype](#the-2016-prototype).
4. **The decoder builds** (`client/public/decoders/`): the licences are confirmed, but no licence text or copyright line stands beside the files. See [Files in the repository](#files-in-the-repository).
5. **Chrome for Testing**, fetched for the tests: which terms of service cover this build? See [Fetched for the tests](#fetched-for-the-tests).
6. **This project's own notice**: which copyright line, and where? See [The notice the EUPL describes](#the-notice-the-eupl-describes).

## Files in the repository

| Item | Where | Came from | Version | Licence | Read in | State |
|---|---|---|---|---|---|---|
| Draco decoder (Google) | `client/public/decoders/draco/draco_decoder.js`, `draco_decoder.wasm`, `draco_wasm_wrapper.js` | npm package `three`, folder `examples/jsm/libs/draco/gltf/` | Draco 1.5.6, as shipped in three 0.186.1 | Apache-2.0 | `examples/jsm/libs/draco/README.md` in `three`; [LICENSE at tag 1.5.6](https://github.com/google/draco/blob/1.5.6/LICENSE) | licence confirmed; notice open |
| Basis Universal transcoder (Binomial) | `client/public/decoders/basis/basis_transcoder.js`, `basis_transcoder.wasm` | npm package `three`, folder `examples/jsm/libs/basis/` | Basis Universal 1.50, as shipped in three 0.186.1 | Apache-2.0 | `examples/jsm/libs/basis/README.md` in `three`; [LICENSE at tag v1_50_0_2](https://github.com/BinomialLLC/basis_universal/blob/v1_50_0_2/LICENSE) | licence confirmed; notice open |
| Zstandard (Facebook), compiled into the Basis transcoder | inside `basis_transcoder.wasm` | the Basis Universal source | not known | BSD-3-Clause | [`.reuse/dep5` at tag v1_50_0_2](https://github.com/BinomialLLC/basis_universal/blob/v1_50_0_2/.reuse/dep5) | licence confirmed; notice open |
| Emscripten support code, written into the decoder builds by the compiler | the `.js` and `.wasm` decoder files | Emscripten | not known | MIT or NCSA | [LICENSE](https://github.com/emscripten-core/emscripten/blob/main/LICENSE) | licence confirmed; notice open |
| Three speech clips | `test/fixtures/lyre-censer.wav`, `thank-you.wav`, `turkish-clip.wav` | the macOS `say` command | see below | no SPDX name | the macOS licence agreement | **open** |
| Text of the EUPL | `LICENSE` | the European Union | 1.2 | the text states its own terms | the file itself: article 5 asks for a copy of the licence with every copy of the work | confirmed |

**The decoder files.** All five are byte for byte the files in three 0.186.1 (compared by SHA-256). The Draco files are the `gltf` variant, not the default one. The two upstream versions come from the messages of the three.js commits that last changed those files ([Draco](https://github.com/mrdoob/three.js/commit/a79f0788dced39e925d001a9566931f03d984951), [Basis](https://github.com/mrdoob/three.js/commit/302240259d4ae8ae54557f7be6f0515a662f256d)). Zstandard is listed because the transcoder answers yes when it is asked whether it was built with it.

**What is open about them.** Section 4 of the Apache licence asks anyone who passes the work on to give a copy of the licence with it. The BSD licence asks that copies in binary form carry its copyright notice and terms. Nothing beside the files does this today, and `three` ships them without those texts too. Adding the licence texts to each decoder folder would settle it. Neither tag has a `NOTICE` file. Basis Universal has one on its main branch now, so look for it when the decoders are updated.

### How the files were checked

- Every path from `git ls-files` was accounted for: 121 files when this register was begun.
- The files that are not text are the two `.wasm` files, the three `.wav` clips and the two `.gz` files in `test/fixtures/traces/`. The `.gz` files are movement recordings made with this tool for its own tests. They are not third-party material.
- There are no fonts, pictures or 3D models in the repository. The test scenes in `test/fixtures/scenes.mjs`, `make-interiors.mjs` and `tone.js` are generated by code.
- Each line of 35 characters or more in the project's own files was compared with every text file in `node_modules`. 17 lines matched, each a single common call such as setting the size of a renderer. No block was copied. This does not find copied code that was reworded, or code from a source that is not in `node_modules`.
- The project's own files hold no copyright line or credit that points to another author's code.

### The 2016 prototype

The README says that this tool rebuilds a prototype from 2016, and the message of the first commit calls it a port. The [2016 repository](https://github.com/ainsleys/glossy) holds no licence file. Its current `package.json` says MIT, but that line came with a snapshot from 2026. A [copy under the organisation where it was made](https://github.com/buzzfeed-openlab/glossy) states no licence.

Six source files of the 2016 copy were compared line by line with the files here: `index.html`, `index.js`, `encoder.html`, `recorder-clean.js`, `public/recorder.js` and `public/socket.io-stream.js`. Four lines match, each a common three.js call. Lines that were reworded would not be found this way.

**Open.** The questions are who holds the rights in the 2016 code, and whether anything from it that is more than an idea remains here. A statement from its author, and from the organisation if it holds rights, would settle both.

### The speech clips

| Clip | Voice | How it was made | Where that is written |
|---|---|---|---|
| `thank-you.wav` | Samantha (English) | `say -v Samantha --file-format=WAVE --data-format=LEI16@16000 -o … "Thank you."` | `playwright.config.js`, above `THANK_YOU_CLIP` |
| `turkish-clip.wav` | Yelda (Turkish) | `say -v Yelda` with the same options and one Turkish sentence | `playwright.config.js`, above `TURKISH_CLIP` |
| `lyre-censer.wav` | Samantha (English) | `say -v Samantha -o clip.aiff "The lyre is hanging over the censer."`, then `ffmpeg -ac 1 -ar 16000` | `test/unit/transcribe-prompt.test.mjs`, beside `VOICE` |

The terms are in the macOS licence agreement, section 2F, "Voices; Live Captions". Read in the [agreement for macOS Tahoe 26](https://www.apple.com/legal/sla/docs/macOSTahoe.pdf) (EA1955). In short, it lets a person use the system voices while running the software, and to make their own content for personal, non-commercial use. It says that no other use is permitted, and it names publishing, redistribution and "public sharing" among the examples, for non-profit purposes too. The clips were added to the repository in November and December 2026. The macOS version they were made on is not recorded, so another edition of the agreement may apply to them.

**Open.** The exact question: does section 2F allow these three recordings to be published in a public repository under the EUPL, which also allows commercial use? Written permission from Apple, or advice from a lawyer, would settle it. Replacing the clips would remove the question for later versions. The old clips would stay in the Git history.

**One way to replace them.** Make the clips with Piper, a speech program that runs on the local machine, and a voice with open terms. For English, the [`en_US-ljspeech-medium`](https://huggingface.co/rhasspy/piper-voices/blob/main/en/en_US/ljspeech/medium/MODEL_CARD) voice was trained on recordings that its card calls public domain, and the voice collection states MIT. For Turkish, the only voice in that collection was trained on data under CC BY-NC-SA 4.0, so it raises a new question. A person could read the Turkish sentence instead and agree to its publication. The tests would have to be run again, because they depend on what the speech model hears.

**The same voices are used in two other places, and nothing from them is in the repository.** On macOS, `playwright.config.js` makes its microphone sound with `say` in the temporary folder when the tests start. `server/speech.js` makes spoken replies with `say` and stores them in the audio folder of the installation. The same section of the agreement speaks about those uses.

## npm packages

The repository holds no package files. `package.json` and `package-lock.json` name the packages, and `npm install` fetches them from the npm registry.

### Named in `package.json`

| Package | Version | Use | Licence (SPDX) | Read in | State |
|---|---|---|---|---|---|
| @huggingface/transformers | 4.3.1 | dependency | Apache-2.0 | `package.json`, `LICENSE` | confirmed |
| @sparkjsdev/spark | 2.3.1 | dependency | MIT | `package.json`, `LICENSE` | confirmed |
| express | 5.3.0 | dependency | MIT | `package.json`, `LICENSE` | confirmed |
| multer | 2.4.0 | dependency | MIT | `package.json`, `LICENSE` | confirmed |
| socket.io | 4.8.4 | dependency | MIT | `package.json`, `LICENSE` | confirmed |
| three-mesh-bvh | 0.9.16 | dependency | MIT | `package.json`, `LICENSE` | confirmed |
| @gltf-transform/core | 4.5.1 | dev dependency | MIT | `package.json`, `LICENSE.md` | confirmed |
| @gltf-transform/extensions | 4.5.1 | dev dependency | MIT | `package.json`, `LICENSE.md` | confirmed |
| @gltf-transform/functions | 4.5.1 | dev dependency | MIT | `package.json`, `LICENSE.md` | confirmed |
| @playwright/test | 1.64.0 | dev dependency | Apache-2.0 | `package.json`, `LICENSE` | confirmed |
| @vitejs/plugin-basic-ssl | 2.3.0 | dev dependency | MIT | `package.json`, `LICENSE` | confirmed |
| concurrently | 9.2.5 | dev dependency | MIT | `package.json`, `LICENSE` | confirmed |
| iwer | 2.6.0 | dev dependency | MIT | `package.json`, `LICENSE` | confirmed |
| sharp | 0.35.5 | dev dependency | Apache-2.0 | `package.json`, `LICENSE` | confirmed |
| socket.io-client | 4.8.4 | dev dependency | MIT | `package.json`, `LICENSE` | confirmed |
| three | 0.186.1 | dev dependency | MIT | `package.json`, `LICENSE` | confirmed |
| vite | 8.3.4 | dev dependency | MIT | `package.json`, `LICENSE.md` | confirmed |

The versions are those in `package-lock.json`. `test/unit/third-party.test.mjs` fails when a package is missing from this table or when a version differs.

### The packages they pull in

```sh
npm ci
node scripts/third-party.mjs          # every package, with its version and licence
node scripts/third-party.mjs --odd    # only those to look at by hand
```

On 24 December 2026 the lock file named 249 packages, the direct ones included. 200 were installed on the machine used (macOS, Apple silicon). The other 49 are builds for other machines, and their licence was read from `package-lock.json` only.

| Licence as stated | Packages |
|---|---|
| MIT | 174 |
| Apache-2.0 | 23 |
| BSD-3-Clause | 13 |
| MPL-2.0 | 12 |
| ISC | 11 |
| LGPL-3.0-or-later | 10 |
| Apache-2.0 AND LGPL-3.0-or-later | 3 |
| Apache-2.0 AND LGPL-3.0-or-later AND MIT | 1 |
| 0BSD | 1 |
| MIT OR CC0-1.0 | 1 |

No package lacks a licence statement, and no licence file that was read contradicts the statement beside it. These need a second look:

| Package | What is unusual |
|---|---|
| `busboy` 1.6.0, `streamsearch` 1.1.0, `xmlhttprequest-ssl` 2.1.2 | The licence field has an old form (`licenses`, a list), so `package-lock.json` shows no licence. The list and the licence file both say MIT. |
| `onnxruntime-node` 1.30.0, `onnxruntime-common` 1.30.0 and 1.31.0-dev.20260911-2a43ec07e, `onnxruntime-web` 1.31.0-dev.20260914-8d85527a0 | The field says MIT and the package has no licence file. The [upstream repository](https://github.com/microsoft/onnxruntime/blob/main/LICENSE) has the MIT text. Two of them are development builds. |
| `@rolldown/binding-darwin-arm64` 1.2.13 | The field says MIT and there is no licence file. The [upstream repository](https://github.com/rolldown/rolldown/blob/main/LICENSE) has the MIT text. |
| `guid-typescript` 1.0.9 | The field says ISC. There is no licence file in the package or in its [upstream repository](https://github.com/NicolasDeveloper/guid-typescript), so no copyright line was found. |
| `@img/sharp-libvips-*` 1.3.4 (10 builds, one installed) | LGPL-3.0-or-later, with no licence file. The package's README lists the libraries inside and their own licences. It comes with `sharp`, which `@huggingface/transformers` also needs, so it is part of a normal installation and not only of the tests. |
| `@img/sharp-win32-*` and `@img/sharp-wasm32` 0.35.5 | They combine Apache-2.0 with LGPL-3.0-or-later. Read from `package-lock.json` only. |
| `lightningcss` 1.33.0 and its builds | MPL-2.0. It comes with `vite` and is used to build the page. |

**What this list does not show.** Some packages carry code from other projects inside their own files, for example `vite` (`LICENSE.md`) and `playwright-core` (`ThirdPartyNotices.txt`). The script reads the package's own statement only. `vite build` puts parts of the client packages into one page, and whether that page keeps their notices was not checked. No built page is in the repository.

## Fetched when the tool runs

None of these files is in the repository.

| Item | When | From | Licence stated there | State |
|---|---|---|---|---|
| Speech model `onnx-community/whisper-base_timestamped` (default, 8-bit) | first transcription | [huggingface.co](https://huggingface.co/onnx-community/whisper-base_timestamped) | none: the page has no licence field and no licence file | **open** |
| `whisper-small_timestamped`, `whisper-large-v3-turbo_timestamped` | only when `GLOSSY_WHISPER_MODEL` names them | the same publisher | none on either page | **open** |
| Controller and hand models, `@webxr-input-profiles/assets` 1.0.x (1.0.20 on 24 December 2026) | when a controller or a hand is drawn as a model | `cdn.jsdelivr.net`; the address is in `client/src/hands.js` and in the `three` package | MIT, "Copyright (c) 2019 Amazon" ([LICENSE.md](https://cdn.jsdelivr.net/npm/@webxr-input-profiles/assets@1.0.20/LICENSE.md)). The README adds that some models show trademarks, which the licence does not cover | confirmed |
| GPU libraries for `onnxruntime-node` | `npm install` on Linux x64 only | NuGet, `Microsoft.ML.OnnxRuntime.Gpu.Linux` 1.30.0 | MIT ([licence shown by NuGet](https://www.nuget.org/packages/Microsoft.ML.OnnxRuntime.Gpu.Linux/1.30.0/License)) | confirmed |

**The speech model.** The page names `openai/whisper-base` as the model it was converted from. [That page](https://huggingface.co/openai/whisper-base) states Apache-2.0. [OpenAI's own repository](https://github.com/openai/whisper#license) says that Whisper's code and weights are under the MIT licence. So the original has a stated licence, in two different forms, and the converted copy has none. The question for the publisher: is the converted copy under the licence of the original, and which one? A licence line on the model's page would settle it.

**Services and programs the user supplies.** With `GLOSSY_TRANSCRIBE=openai` or the cloud fallback, clips go to OpenAI's service under the terms of the user's own account. Both are off by default. `ffmpeg` and Node are installed by the user. [FFmpeg](https://ffmpeg.org/legal.html) is LGPL-2.1-or-later, or GPL-2.0-or-later when it is built with certain parts.

## Fetched for the tests

| Item | Fetched by | From | Licence stated there | State |
|---|---|---|---|---|
| Models and textures for the assembled rooms, listed in `test/fixtures/assemble-interiors.mjs` | `node test/fixtures/fetch-polyhaven.mjs` | Poly Haven | CC0-1.0 for all assets ([licence page](https://polyhaven.com/license)) | confirmed |
| Chrome Headless Shell 156.0.8078.4 | `npx playwright install chromium` | Playwright's download server | BSD-3-Clause for the browser's own code, in `LICENSE.headless_shell` in the download, which also lists the code it includes | confirmed |
| Chrome for Testing 156.0.8078.4 | the same command | the same server | all rights reserved by Google, with a pointer to the browser's terms of service (`ABOUT` in the download); no open licence for the build as a whole | **open** |
| Playwright's `ffmpeg` build | the same command | the same server | LGPL-2.1, in `COPYING.LGPLv2.1` in the download | confirmed |

The question for Chrome for Testing is which terms of service cover this build. The `ABOUT` file sends the reader to a page inside the browser, which was not read. Reading that page would settle it. The tests run without a window by default, so they use the headless shell. Installing only that build (`npx playwright install --only-shell chromium`) would avoid the other one.

The README also names sample models that were tried by hand. They are not in the repository and no script fetches them.

## The notice the EUPL describes

The opening of the EUPL says that it applies when the licensor has put the notice "Licensed under the EUPL" directly after the copyright notice of the work, or has shown in any other way that they license the work under it. Here the README and `package.json` say EUPL-1.2 and `LICENSE` holds the text. No file has a copyright line with that notice after it.

| Option | What it takes | What it leaves |
|---|---|---|
| One notice for the whole work, in the README's licence section | two lines and a few minutes | a file that is copied out alone carries no notice |
| A short header in every source file | about 87 JavaScript and HTML files, a rule for new files and a test to hold it; conflicts with branches that are open at the time | nothing: each file states its licence |

**Open.** Both need a decision first: the name of the copyright holder, or holders, and the year. No header has been added.

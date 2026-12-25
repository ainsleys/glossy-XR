# Third-party material

This file lists the material in and around this repository that was not written for it, with the licence each item states and the place where that was read. It was made on 24 December 2026. It repeats what each item's own terms say. It is not legal advice and it draws no legal conclusion.

*Confirmed* means that the licence was read in the item itself or on its publisher's own page. *Open* means that it could not be confirmed there, or that something still has to be decided. "SPDX" names are the short licence names from [spdx.org/licenses](https://spdx.org/licenses/).

## Open

1. **Three speech clips** (`test/fixtures/*.wav`): may clips made with the built-in macOS voices be in a public repository? See [The speech clips](#the-speech-clips).
2. **The default speech model** (`onnx-community/whisper-base_timestamped`): under which licence is this converted copy published? Its page states none. See [Fetched when the tool runs](#fetched-when-the-tool-runs).
3. **The 2016 prototype**: who holds the rights in it, and does any of its code remain here? See [The 2016 prototype](#the-2016-prototype).
4. **Compiler code inside the decoder builds** (`client/public/decoders/`): which versions of Emscripten and of the Closure Compiler made them, and does the text of the LLVM licence belong beside them too? See [The decoder files](#the-decoder-files).
5. **The two Chrome builds** fetched for the tests (Chrome Headless Shell and Chrome for Testing): which terms cover each build as a whole? See [Fetched for the tests](#fetched-for-the-tests).
6. **This project's own notice**: which copyright line, and where? See [The notice the EUPL describes](#the-notice-the-eupl-describes).
7. **Code from elsewhere inside the packages of the built page** (`three`, `@sparkjsdev/spark`, `three-mesh-bvh`, `engine.io-client`, `engine.io-parser` and `socket.io-client`): which notices does the built page need for it, beyond those it now carries? See [The built page](#the-built-page).

## Files in the repository

| Item | Where | Came from | Version | Licence | Read in | State |
|---|---|---|---|---|---|---|
| Draco decoder (Google) | `client/public/decoders/draco/`, three files | npm package `three`, folder `examples/jsm/libs/draco/gltf/` | Draco 1.5.6, as shipped in three 0.186.1 | Apache-2.0 | `examples/jsm/libs/draco/README.md` in `three`; [LICENSE at tag 1.5.6](https://github.com/google/draco/blob/1.5.6/LICENSE) | confirmed |
| Basis Universal transcoder (Binomial) | `client/public/decoders/basis/`, two files | npm package `three`, folder `examples/jsm/libs/basis/` | Basis Universal 1.50, as shipped in three 0.186.1 | Apache-2.0 | `examples/jsm/libs/basis/README.md` in `three`; [LICENSE at tag v1_50_0](https://github.com/BinomialLLC/basis_universal/blob/v1_50_0/LICENSE) | confirmed |
| Zstandard (Facebook) | inside `basis_transcoder.wasm` | the Basis Universal source, `zstd/zstddeclib.c` | 1.4.9 | BSD-3-Clause | [`zstd/LICENSE` at tag v1_50_0](https://github.com/BinomialLLC/basis_universal/blob/v1_50_0/zstd/LICENSE) | confirmed |
| Emscripten support code, and parts of the musl C library that it links | inside the decoder files | the Emscripten compiler | not known | MIT or NCSA; musl is MIT | [LICENSE](https://github.com/emscripten-core/emscripten/blob/3.1.30/LICENSE) and [musl's COPYRIGHT](https://github.com/emscripten-core/emscripten/blob/3.1.30/system/lib/libc/musl/COPYRIGHT) | licence confirmed; version open |
| Closure Compiler helper code (Google) | inside `draco_wasm_wrapper.js` | the Closure Compiler | not known | Apache-2.0 | [COPYING](https://github.com/google/closure-compiler/blob/v20230206/COPYING) | licence confirmed; version open |
| Licence texts for the decoders | `client/public/decoders/LICENSES/`, eight texts with their checksums | the projects above | see the `README.md` there | each is the licence or copyright notice itself | the files themselves | confirmed |
| Three speech clips | `test/fixtures/lyre-censer.wav`, `thank-you.wav`, `turkish-clip.wav` | the macOS `say` command | see below | no SPDX name | the macOS licence agreement | **open** |
| Text of the EUPL | `LICENSE` | the European Union | 1.2 | the text states its own terms | the file itself: article 5 asks for a copy of the licence with every copy of the work | confirmed |

### The decoder files

| File in `client/public/decoders/` | Licence texts in `client/public/decoders/LICENSES/` |
|---|---|
| `draco/draco_decoder.js` | `Draco-LICENSE.txt`, `Draco-AUTHORS.txt`, `Emscripten-LICENSE.txt`, `musl-COPYRIGHT.txt` |
| `draco/draco_decoder.wasm` | `Draco-LICENSE.txt`, `Draco-AUTHORS.txt`, `Emscripten-LICENSE.txt`, `musl-COPYRIGHT.txt` |
| `draco/draco_wasm_wrapper.js` | `Draco-LICENSE.txt`, `Draco-AUTHORS.txt`, `Emscripten-LICENSE.txt`, `Closure-Compiler-COPYING.txt` |
| `basis/basis_transcoder.js` | `Basis-Universal-LICENSE.txt`, `Basis-Universal-copyright.txt`, `Emscripten-LICENSE.txt` |
| `basis/basis_transcoder.wasm` | `Basis-Universal-LICENSE.txt`, `Basis-Universal-copyright.txt`, `Zstandard-LICENSE.txt`, `Emscripten-LICENSE.txt`, `musl-COPYRIGHT.txt` |

**Where the builds come from.** All five files are byte for byte the files in three 0.186.1, and also the files that the two projects publish at their own tags: `javascript/draco_*_gltf.*` in Draco 1.5.6 and `webgl/transcoder/build/` in Basis Universal v1_50_0 (compared by SHA-256). They have not been changed here.

**Where the texts come from.** Each text is a byte for byte copy of a file at the tag named in `client/public/decoders/LICENSES/README.md`. Neither project has a `NOTICE` file at its tag. Basis Universal has one on its main branch now, so look for it when the decoders are updated. The two Apache licence files carry no copyright line of their own, so each project's own list of copyright holders stands beside them.

**What the licences ask for.** Section 4 of the Apache licence asks anyone who passes the work on to give a copy of the licence with it. The BSD licence asks that copies in binary form carry its copyright notice and terms. The MIT licence asks for its notice in all copies. The texts are in `client/public`, so `vite build` copies them into the built page beside the decoders. A server that sends the decoders to browsers therefore offers the texts too, for example at `/decoders/LICENSES/README.md`. The licences do not name that place: they ask for the texts to go with the copies. The page never loads them, so they cost nothing at run time.

**What is still open.** The builds do not say which versions of Emscripten and the Closure Compiler made them. For Emscripten, the licence file is the same in versions 2.0.0, 3.1.0, 3.1.30, 3.1.67 and 4.0.0. Musl's notice is the same in the last four; 2.0.0 has an older one with earlier years and fewer names. For the Closure Compiler, the file is the same in the versions of February 2018, April 2020 and February 2023. A word from the two projects about their build tools would answer it. Which parts of musl are in the builds was not checked. Emscripten also links the LLVM C++ library, and names from it stand in both `.wasm` files. Its licence is Apache-2.0 with the LLVM exception ([text](https://github.com/emscripten-core/emscripten/blob/3.1.30/system/lib/libcxx/LICENSE.TXT)). The exception speaks about parts that end up in a build because source code was compiled, and says that those may be passed on without meeting sections 4(a), 4(b) and 4(d). The text is not included here. Whether the exception covers these builds is open.

### How the files were checked

- Every path from `git ls-files` was accounted for: 121 files when this register was begun. The files added since are this register, its script and test, and the licence texts.
- The files that are not text are the two `.wasm` files, the three `.wav` clips and the two `.gz` files in `test/fixtures/traces/`. The `.gz` files are movement recordings made with this tool for its own tests. They are not third-party material.
- There are no fonts, pictures or 3D models in the repository. The test scenes in `test/fixtures/scenes.mjs`, `make-interiors.mjs` and `tone.js` are generated by code.
- Each line of 35 characters or more in the project's own files was compared with the files in `node_modules` that end in `.js`, `.mjs`, `.cjs`, `.ts`, `.tsx`, `.css`, `.html`, `.glsl` or `.md`. Files of 8 MB or more were skipped, and so were package lines over 4,000 characters, which leaves out most minified code. 17 lines matched, each a single line, and no block of lines. One is in `loadMeshes` in `client/src/hands.js`, which takes some of the same steps as `XRHandMeshModel.js` in `three` (MIT): the same model address, and the same search for the hand's mesh. This check does not find copied code that was reworded, or code from a source that is not in `node_modules`.
- The project's own files hold no copyright line or credit that points to another author's code.

### The 2016 prototype

The README says that this tool rebuilds a prototype from 2016, and the message of the first commit calls it a port. The [2016 repository](https://github.com/ainsleys/glossy) holds no licence file. Its current `package.json` says MIT, but that line came with a snapshot from 2026. A [copy under the organisation where it was made](https://github.com/buzzfeed-openlab/glossy) states no licence.

Six source files of the 2016 copy were compared line by line with the files here: `index.html`, `index.js`, `encoder.html`, `recorder-clean.js`, `public/recorder.js` and `public/socket.io-stream.js`. Four lines match, each a common three.js call. Lines that were reworded would not be found this way.

**Open.** The questions are who holds the rights in the 2016 code, and whether anything from it that is more than an idea remains here. A statement from its author, and from the organisation if it holds rights, would answer both.

### The speech clips

| Clip | Voice | How it was made | Where that is written |
|---|---|---|---|
| `thank-you.wav` | Samantha (English) | `say -v Samantha --file-format=WAVE --data-format=LEI16@16000 -o … "Thank you."` | `playwright.config.js`, above `THANK_YOU_CLIP` |
| `turkish-clip.wav` | Yelda (Turkish) | `say -v Yelda` with the same options and one Turkish sentence | `playwright.config.js`, above `TURKISH_CLIP` |
| `lyre-censer.wav` | Samantha (English) | `say -v Samantha -o clip.aiff "The lyre is hanging over the censer."`, then `ffmpeg -ac 1 -ar 16000` | `test/unit/transcribe-prompt.test.mjs`, beside `VOICE` |

The terms are in the macOS licence agreement, section 2F, "Voices; Live Captions". Read in the [agreement for macOS Tahoe 26](https://www.apple.com/legal/sla/docs/macOSTahoe.pdf) (EA1955). In short, it lets a person use the system voices while running the software, and to make their own content for personal, non-commercial use. It says that no other use is permitted, and it names publishing, redistribution and "public sharing" among the examples, for non-profit purposes too. The clips were added to the repository in November and December 2026. The macOS version they were made on is not recorded, so another edition of the agreement may apply to them.

**Open.** The exact question: does section 2F allow these three recordings to be published in a public repository under the EUPL, which also allows commercial use? Written permission from Apple, or advice from a lawyer, would answer it. If the clips are replaced, later versions no longer hold them. The old clips stay in the Git history.

**One way to replace them.** Make the clips with Piper, a speech program that runs on the local machine, and a voice with open terms. For English, the [`en_US-ljspeech-medium`](https://huggingface.co/rhasspy/piper-voices/blob/main/en/en_US/ljspeech/medium/MODEL_CARD) voice was trained on recordings that its card calls public domain, and the voice collection states MIT. For Turkish, the only voice in that collection was trained on data under CC BY-NC-SA 4.0, so it raises a new question. A person could read the Turkish sentence instead and agree to its publication. The tests would have to be run again, because they depend on what the speech model hears.

**Other places that use a system voice.** No sound from them is in the repository.

| Where | What it does |
|---|---|
| `playwright.config.js` | On macOS it makes the tests' microphone sounds with `say`, in the temporary folder, when the tests start. |
| `test/fixtures/sweep.mjs` | It makes a sentence with `say`, in a voice the caller chooses, in a new temporary folder that it removes at the end. |
| `server/speech.js` | On macOS it makes spoken replies with `say`, in the voice named by `GLOSSY_TTS_VOICE` or the system's own, and stores them in the audio folder of the installation. |
| `client/src/main.js`, `speak` | It asks the browser to read a question aloud. The browser chooses the voice, which may be one of the system's. The page stores no sound file of it. |

Section 2F of the macOS agreement speaks about the use of the system voices in general, so it is the place to read for the `say` uses too. `test/unit/speech.test.mjs` names a voice but replaces `say` with a stand-in and makes no sound.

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
| iwer | 2.10.0 | dev dependency | MIT | `package.json`, `LICENSE` | confirmed |
| sharp | 0.35.5 | dev dependency | Apache-2.0 | `package.json`, `LICENSE` | confirmed |
| socket.io-client | 4.8.4 | dev dependency | MIT | `package.json`, `LICENSE` | confirmed |
| three | 0.186.1 | dev dependency | MIT | `package.json`, `LICENSE` | confirmed |
| vite | 8.3.4 | dev dependency | MIT | `package.json`, `LICENSE.md` | confirmed |

The versions are those in `package-lock.json`. `test/unit/third-party.test.mjs` fails when a package is missing from this table, or when a version or a licence differs from what the package states.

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
| (MIT OR CC0-1.0) | 1 |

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

**What this list does not show.** Some packages carry code from other projects inside their own files, for example `vite` (`LICENSE.md`) and `playwright-core` (`ThirdPartyNotices.txt`). The script reads the package's own statement only.

## The built page

`npm run build` writes a page to `dist/`. No built page is in the repository. This section is for a person who hosts one. It was checked on 24 December 2026.

**Code in it.** Code from ten packages: `three`, `three-mesh-bvh`, `@sparkjsdev/spark`, `socket.io-client`, `socket.io-parser`, `engine.io-client`, `engine.io-parser`, `@socket.io/component-emitter`, and a few lines each from `vite` and `rolldown`. All ten state MIT.

**Notices in it.** The build drops comments. A search of every script in `dist/assets/` and both HTML files for "copyright", "@license", "licensed under" and "permission is hereby" found nothing. The MIT licence asks for its copyright and permission notice in all copies. Since this was found, a build step (`noticesPlugin` in `scripts/third-party.mjs`) writes `THIRD-PARTY-NOTICES.txt` into the page's folder. It holds the licence file of each of the ten packages, a `NOTICE` file where a package has one (none does today), and the comments in the modules used that name a copyright, a licence or an import from another address. For `vite` it holds Vite's own licence and not the list of what the Vite program bundles. The page has no link to it.

**Decoder files in it.** `DRACOLoader.js` and `KTX2Loader.js` in `three` name their own decoder files, so the build copies seven more into `dist/assets/`, beside the five in `dist/decoders/`. The page sets its own paths to `/decoders/`.

| File in `dist/assets/` (the build adds a code to each name) | Named by | What it is |
|---|---|---|
| `draco_wasm_wrapper` `.js`, `draco_decoder` `.wasm` (192,420 bytes) | `DRACOLoader.js` | the same as in `client/public/decoders/draco/` |
| `basis_transcoder` `.js`, `basis_transcoder` `.wasm` | `KTX2Loader.js` | the same as in `client/public/decoders/basis/` |
| `draco_decoder` `.js`, `draco_wasm_wrapper` `.js`, `draco_decoder` `.wasm` (285,747 bytes) | `DRACOLoader.js` | Draco's default build. Byte for byte the files in `javascript/` at [Draco's tag 1.5.6](https://github.com/google/draco/tree/1.5.6/javascript) |

The texts for Draco, Basis Universal, Zstandard, Emscripten, musl and the Closure Compiler in `dist/decoders/LICENSES/` are those of the projects behind these seven files too. `THIRD-PARTY-NOTICES.txt` points to that folder. The open points about compiler code are the same as for the five.

**Code from elsewhere inside these packages.** The packages say so themselves, in the comments and file names listed here. The code named is in the built page unless the last column says otherwise.

| Package | Code | What the package says about it | In the notices file |
|---|---|---|---|
| `engine.io-client` | `contrib/parseqs.js` | imported from [galkn/querystring](https://github.com/galkn/querystring) | that comment |
| `engine.io-client` | `contrib/parseuri.js` | imported from [galkn/parseuri](https://github.com/galkn/parseuri); author Steven Levithan, "MIT license" | those comments |
| `engine.io-client` | `contrib/has-cors.js` | imported from [component/has-cors](https://github.com/component/has-cors) | that comment |
| `engine.io-parser` | `contrib/base64-arraybuffer.js` | imported from [socketio/base64-arraybuffer](https://github.com/socketio/base64-arraybuffer) | that comment |
| `socket.io-client` | `contrib/backo2.js` | no source named; the file has the name of the npm package `backo2` | nothing |
| `three` | `libs/meshopt_decoder.module.js` | meshoptimizer, MIT, with a copyright line | that comment |
| `three` | `libs/motion-controllers.module.js` | `@webxr-input-profiles/motion-controllers` 1.0.0 | nothing |
| `three` | `libs/ktx-parse.module.js`, `libs/zstddec.module.js` | nothing; `zstddec` also holds a compiled decoder for Zstandard data | nothing |
| `three` | `PCDLoader.js`, `decompressLZF` | from [taketwo/three-pcd-loader](https://gitlab.com/taketwo/three-pcd-loader) | nothing |
| `three` | `Triangle.closestPointToPoint` | "(c) 2005 Elsevier Inc., under the accompanying license", from the book Real-Time Collision Detection | that comment |
| `three` | `Matrix4.invert` | based on [gl-matrix](https://github.com/toji/gl-matrix) | nothing |
| `three` | `Ray.distanceSqToSegment` | from [GeometricTools](https://github.com/pmjoniak/GeometricTools) | nothing |
| `three` | `BufferGeometry.computeTangents` | based on a page at terathon.com | nothing |
| `three` | `generateUUID` | a link to an answer on Stack Overflow | nothing |
| `three` | `KTX2Loader.js`, the table of transcoder formats | source: Basis Universal's texture test page | nothing |
| `three-mesh-bvh` | `MathUtilities.js` | links to two files of [MathGeoLib](https://github.com/juj/MathGeoLib) and to an answer on Stack Overflow | nothing |
| `three-mesh-bvh` | `ExtendedTriangle.js` | based on Möller's algorithm, with a link to a [reference implementation](https://github.com/erich666/jgt-code) | nothing |
| `three-mesh-bvh` | `ThreeRayIntersectUtilities.js` | "Ripped and modified" from three.js | the licence of `three` |
| `@sparkjsdev/spark` | `fflate` | named in Spark's source map | nothing |
| `@sparkjsdev/spark` | a compiled Rust program, with the Rust libraries it uses | named in Spark's source map; `LICENSE` names no library | nothing |

`three.core.js` also names mapbox/earcut, paper.js and lightgl.js as sources. That code is not in this page, because the build drops what the page does not use.

**How this was searched.** A script took the source file of every module in the build. It read the comments, and the shader text inside strings, for words such as "imported", "copied", "adapted", "ported", "taken", "based on", "thanks", "author", "copyright", "(c)" and "licence", and for links to other sites. The hits were read by hand, and links to standards, papers, articles and issue pages were left out. A second build that keeps function names showed which of the named functions are in the page. Files named `contrib` or `libs` and Spark's source map were looked at too.

**What the search cannot find.** Code that came from elsewhere and does not say so, a credit in other words, credits that a package removed before it was published (Spark, `ktx-parse` and `zstddec` are published in a compiled or shortened form), and anything inside compiled code.

**Open.** The question is which licences and copyright lines these parts have, at the versions bundled, and which of them the notices file has to carry. A comment that names a source is not its licence text. The texts of `fflate` can be read in this installation: npm installs version 0.8.3 for Spark, with its licence file, in `node_modules/fflate`. Which version Spark's own file holds is not shown. The smallest next step is to collect the licence texts from the projects named in the table and let the build step add them. The Rust libraries need Spark's own lock file.

**A limit of the build step.** It expects `rolldown` at the top of `node_modules`, where `npm ci` puts it. If it stood inside `vite`, the build would stop with an error.

## Fetched when the tool runs

None of these files is in the repository.

| Item | When | From | Licence stated there | State |
|---|---|---|---|---|
| Speech model `onnx-community/whisper-base_timestamped` (default, 8-bit) | first transcription | [huggingface.co](https://huggingface.co/onnx-community/whisper-base_timestamped) | none: the page has no licence field and no licence file | **open** |
| `whisper-small_timestamped`, `whisper-large-v3-turbo_timestamped` | only when `GLOSSY_WHISPER_MODEL` names them | the same publisher | none on either page | **open** |
| Controller and hand models, `@webxr-input-profiles/assets` 1.0.x (1.0.20 on 24 December 2026) | when a controller or a hand is drawn as a model | `cdn.jsdelivr.net`; the address is in `client/src/hands.js` and in the `three` package | MIT, "Copyright (c) 2019 Amazon" ([LICENSE.md](https://cdn.jsdelivr.net/npm/@webxr-input-profiles/assets@1.0.20/LICENSE.md)). The README adds that some models show trademarks, which the licence does not cover | confirmed |
| GPU libraries for `onnxruntime-node` | `npm install` on Linux x64 only | NuGet, `Microsoft.ML.OnnxRuntime.Gpu.Linux` 1.30.0 | MIT ([licence shown by NuGet](https://www.nuget.org/packages/Microsoft.ML.OnnxRuntime.Gpu.Linux/1.30.0/License)) | confirmed |

**The speech model.** The page names `openai/whisper-base` as the model it was converted from. [That page](https://huggingface.co/openai/whisper-base) states Apache-2.0. [OpenAI's own repository](https://github.com/openai/whisper#license) says that Whisper's code and weights are under the MIT licence. So the original has a stated licence, in two different forms, and the converted copy has none. The question for the publisher: is the converted copy under the licence of the original, and which one? A licence line on the model's page would answer it.

**Services and programs the user supplies.** With `GLOSSY_TRANSCRIBE=openai` or the cloud fallback, clips go to OpenAI's service under the terms of the user's own account. Both are off by default. `ffmpeg` and Node are installed by the user. [FFmpeg](https://ffmpeg.org/legal.html) is LGPL-2.1-or-later, or GPL-2.0-or-later when it is built with certain parts.

**How a new address is noticed.** `test/unit/third-party.test.mjs` reads the strings in the code, the scripts and the tests, and fails when one holds the address of a host that is not listed there. Comments do not count. It passes hosts that can never be a third party: this machine's own addresses, loopback, link-local and private ranges, the address ranges reserved for documentation (192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24, 2001:db8::/32 and 3fff::/20), and the reserved names (`.example`, `.test`, `.invalid`, `.localhost`, and `example.com`, `example.net` and `example.org` with their subdomains). It counts a host only when the string holds all of it. An address whose host is built from parts, or is followed directly by a variable, is listed in the test's output and does not fail, so such a line needs a reader.

## Fetched for the tests

| Item | Fetched by | From | Licence stated there | State |
|---|---|---|---|---|
| Models and textures for the assembled rooms, listed in `test/fixtures/assemble-interiors.mjs` | `node test/fixtures/fetch-polyhaven.mjs` | Poly Haven | CC0-1.0 for all assets ([licence page](https://polyhaven.com/license)) | confirmed |
| Chrome Headless Shell 156.0.8078.4 | `npx playwright install chromium` | Playwright's download server | two statements: `LICENSE.headless_shell` opens with the BSD-3-Clause text of the Chromium project and lists the code it includes; `ABOUT` says all rights reserved by Google and points to the browser's terms of service | **open** |
| Chrome for Testing 156.0.8078.4 | the same command | the same server | the same `ABOUT` file; no licence file for the browser as a whole was found | **open** |
| Playwright's `ffmpeg` build | the same command | the same server | LGPL-2.1, in `COPYING.LGPLv2.1` in the download | confirmed |

The question for both Chrome builds is which terms cover the build as a whole. The `ABOUT` file is the same in both. It sends the reader to a page inside the browser, `chrome://terms`, which was not read. The tests run without a window by default, so they use the headless shell. `npx playwright install --only-shell chromium` fetches that build alone. That leaves out Chrome for Testing, but the question for the headless shell stays.

The README also names sample models that were tried by hand. They are not in the repository and no script fetches them.

## The notice the EUPL describes

The opening of the EUPL says that it applies when the licensor has put the notice "Licensed under the EUPL" directly after the copyright notice of the work, or has shown in any other way that they license the work under it. Here the README and `package.json` say EUPL-1.2 and `LICENSE` holds the text. No file has a copyright line with that notice after it.

| Option | What it takes | What it leaves |
|---|---|---|
| One notice for the whole work, in the README's licence section | two lines and a few minutes | a file that is copied out alone carries no notice |
| A short header in every source file | about 87 JavaScript and HTML files, a rule for new files and a test to hold it; conflicts with branches that are open at the time | nothing: each file states its licence |

**Open.** Both need a decision first: the name of the copyright holder, or holders, and the year. No header has been added.

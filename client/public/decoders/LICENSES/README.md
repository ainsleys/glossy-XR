# Licence texts for the decoder builds

The files in `../draco/` and `../basis/` are third-party builds, copied unchanged. Each text here is a byte for byte copy of the file named in the last column.

| Text | Covers | In these files | Taken from |
|---|---|---|---|
| `Draco-LICENSE.txt`, `Draco-AUTHORS.txt` | Draco 1.5.6 (Apache-2.0; the authors file names the copyright holders) | all three in `draco/` | [google/draco, tag 1.5.6](https://github.com/google/draco/tree/1.5.6): `LICENSE`, `AUTHORS` |
| `Basis-Universal-LICENSE.txt`, `Basis-Universal-copyright.txt` | Basis Universal 1.50 (Apache-2.0; the second file names the copyright holders) | both in `basis/` | [BinomialLLC/basis_universal, tag v1_50_0](https://github.com/BinomialLLC/basis_universal/tree/v1_50_0): `LICENSE`, `.reuse/dep5` |
| `Zstandard-LICENSE.txt` | Zstandard 1.4.9 (BSD-3-Clause) | `basis/basis_transcoder.wasm` | the same tag: `zstd/LICENSE` |
| `Emscripten-LICENSE.txt` | support code that the Emscripten compiler adds (MIT or NCSA) | all five | [emscripten-core/emscripten, tag 3.1.30](https://github.com/emscripten-core/emscripten/tree/3.1.30): `LICENSE` |
| `musl-COPYRIGHT.txt` | musl, the C library that Emscripten links (MIT) | `draco/draco_decoder.js` and both `.wasm` files | the same tag: `system/lib/libc/musl/COPYRIGHT` |
| `Closure-Compiler-COPYING.txt` | helper code from the Closure Compiler, "Copyright 2016 The Closure Compiler Authors" (Apache-2.0) | `draco/draco_wasm_wrapper.js` | [google/closure-compiler, tag v20230206](https://github.com/google/closure-compiler/tree/v20230206): `COPYING` |

Neither Draco nor Basis Universal has a `NOTICE` file at its tag. The versions of Emscripten and of the Closure Compiler that made the builds are not known; `THIRD-PARTY.md` at the root of the repository says what that leaves open.

`SHA256SUMS` holds the checksum of each text and each decoder file. Check them in this folder with `shasum -a 256 -c SHA256SUMS`.

`vite build` adds seven more decoder files to the built page, in `assets/`. Four are copies of files here under new names. Three are Draco's default build, also from tag 1.5.6. The texts here are those of the same projects.

The page does not load anything in this folder.

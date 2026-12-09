# resvg 0.51.0 Linux x86_64: 第三者通知のレビュー用メモ

状態: **通知候補の調査中。配布通知、方式採用、標準 PNG の検収は未完了。**
対象は Diaglet [Issue #22](https://github.com/Murata-11/Diaglet/issues/22) と
[REQUIREMENTS.md v1.0 §5.1 / FR-006 / AT-002](https://github.com/Murata-11/Diaglet/blob/1f3e01f6dee8f030b4c200e5071604c693328b1a/REQUIREMENTS.md)。
旧試作の再試験や変更はしていない。公開アーカイブを別途取得し、既報のアーカイブ SHA-256
`e2a3e1fd663fe4d1bb9569b8080dd86115194a47cdf3462c98bdcb2f1c453bb8`
と ELF SHA-256
`fa6d8b1fb091c23cb1528fb42a2f747a0d406887dca199d1d31e216aed0550ce`
との一致を確認した。ELF は実行していない。

## 証拠の境界

* [リリース job 146881482753](https://github.com/linebender/resvg/actions/runs/47891121794/job/146881482753) は
  `v0.51.0` を commit `b923c756ac3fbbbac9d456a1485bdd8158438b7f` にチェックアウトし、
  最初に `cargo build --release` を実行した。これは workspace の
  [default-members = crates/resvg](https://github.com/linebender/resvg/blob/v0.51.0/Cargo.toml)
  をビルドする。後続の `usvg` 単独ビルドは対象外。
* [最初のビルドの抽出ログ](resvg-linux-x86_64-first-build.log) は job の開始マーカーから
  最初の `Finished` までのコンパイル行を保存したもの。75 行すべての名前と版は
  [v0.51.0 Cargo.lock](https://github.com/linebender/resvg/blob/v0.51.0/Cargo.lock)
  と一致する。公式 lock の SHA-256 は
  `4b52bff5fb97a05499a97bfb91b581b3c74fad5d807910ea34ac2a79b7807040`。
  抽出ログの SHA-256 は
  `4e6393ff706a867bd9e84a8495f4ba5752efe2b42cc937214b8056ae285fec09`。
* [resvg の manifest](https://github.com/linebender/resvg/blob/v0.51.0/crates/resvg/Cargo.toml) は
  既定機能に `svgz`、`text`、`system-fonts`、`memmap-fonts`、
  **`raster-images`** を含む。`raster-images` は `gif`、
  `image-webp`、`zune-jpeg` を有効にする。
  [usvg の manifest](https://github.com/linebender/resvg/blob/v0.51.0/crates/usvg/Cargo.toml)
  は resvg から `default-features = false` で参照され、必要な機能が
  resvg 側から伝播する。

## Linux ELF の静的確認

[公式 v0.51.0 の Linux x86_64 アーカイブ](https://github.com/linebender/resvg/releases/download/v0.51.0/resvg-linux-x86_64.tar.gz)
を取得し、上記 SHA-256 と一致したものから `resvg` を展開した。
`readelf -lW` の interpreter は `/lib64/ld-linux-x86-64.so.2`。
`readelf -dW` の `DT_NEEDED` は `libgcc_s.so.1`、
`libm.so.6`、`libc.so.6`、`ld-linux-x86-64.so.2` で、
`RPATH` と `RUNPATH` は見つからなかった。`readelf -W --version-info`
の要求には `GCC_3.0`、`GCC_3.3`、`GCC_4.2.0` と
`GLIBC_2.2.5` から `GLIBC_2.35` までの15種の GLIBC 版がある。
これはリンク時の静的情報であり、古い Linux での起動・描画や最小 glibc
版を実環境で確認した結果ではない。

## 優先して確認した通知候補

「通常」は manifest の通常依存経路があること。「開発のみ」はその *指定元*
manifest での分類。「ビルド時／未確定」はコンパイル行から最終 ELF への組込みを
判断できないことを示す。リンクは各版の配布ソース中のライセンス**原文**。
MIT/Apache の両択は片方の文面だけで通知が足りるという判断ではない。

| 名前・固定版 | 機能・経路 | 分類 | 原文 |
|---|---|---|---|
| resvg 0.51.0 | SVG 描画、CLI | 対象本体 | [MIT](https://github.com/linebender/resvg/blob/v0.51.0/crates/resvg/LICENSE-MIT) / [Apache](https://github.com/linebender/resvg/blob/v0.51.0/crates/resvg/LICENSE-APACHE) |
| usvg 0.51.0 | SVG 解析・整形、文字 | 通常、resvg 経由 | [MIT](https://github.com/linebender/resvg/blob/v0.51.0/crates/usvg/LICENSE-MIT) / [Apache](https://github.com/linebender/resvg/blob/v0.51.0/crates/usvg/LICENSE-APACHE) |
| svgtypes 0.16.2 | SVG 型・構文解析 | 通常、resvg/usvg 経由 | [MIT](https://github.com/linebender/resvg/blob/v0.51.0/crates/svgtypes/LICENSE-MIT) / [Apache](https://github.com/linebender/resvg/blob/v0.51.0/crates/svgtypes/LICENSE-APACHE) |
| filtra 0.1.0 | SVG フィルタ | 通常、resvg 直接 | [MIT](https://docs.rs/crate/filtra/0.1.0/source/LICENSE-MIT) / [Apache](https://docs.rs/crate/filtra/0.1.0/source/LICENSE-APACHE) |
| tiny-skia 0.12.0 | 描画、PNG 処理 | 通常、resvg 直接 | [BSD-3-Clause](https://docs.rs/crate/tiny-skia/0.12.0/source/LICENSE) |
| png 0.18.1 | tiny-skia の既定 `png-format` による PNG 処理 | 通常、tiny-skia 経由。resvg では別途開発依存 | [MIT](https://docs.rs/crate/png/0.18.1/source/LICENSE-MIT) / [Apache](https://docs.rs/crate/png/0.18.1/source/LICENSE-APACHE) |
| gif 0.14.2 | 埋込 GIF のデコード | 通常、`raster-images` | [MIT](https://docs.rs/crate/gif/0.14.2/source/LICENSE-MIT) / [Apache](https://docs.rs/crate/gif/0.14.2/source/LICENSE-APACHE) |
| image-webp 0.2.4 | 埋込 WebP のデコード | 通常、`raster-images` | [MIT](https://docs.rs/crate/image-webp/0.2.4/source/LICENSE-MIT) / [Apache](https://docs.rs/crate/image-webp/0.2.4/source/LICENSE-APACHE) |
| zune-jpeg 0.5.15 | 埋込 JPEG のデコード | 通常、`raster-images` | [MIT](https://docs.rs/crate/zune-jpeg/0.5.15/source/LICENSE-MIT) / [Apache](https://docs.rs/crate/zune-jpeg/0.5.15/source/LICENSE-APACHE) / [Zlib](https://docs.rs/crate/zune-jpeg/0.5.15/source/LICENSE-ZLIB) |
| fontdb 0.24.0 | システム書体検索、memmap | 通常、usvg の文字機能 | [MIT](https://docs.rs/crate/fontdb/0.24.0/source/LICENSE) |
| harfrust 0.16.1 | 文字の shaping | 通常、usvg の文字機能 | [MIT](https://docs.rs/crate/harfrust/0.16.1/source/LICENSE) |
| skrifa 0.50.0 | フォント読込・輪郭 | 通常、usvg の文字機能 | [MIT](https://docs.rs/crate/skrifa/0.50.0/source/LICENSE-MIT) / [Apache](https://docs.rs/crate/skrifa/0.50.0/source/LICENSE-APACHE) |
| flate2 1.1.9 | SVGZ と PNG 系圧縮 | 通常、usvg の `svgz` と png 経由 | [MIT](https://docs.rs/crate/flate2/1.1.9/source/LICENSE-MIT) / [Apache](https://docs.rs/crate/flate2/1.1.9/source/LICENSE-APACHE) |
| imagesize 0.15.0 | usvg の画像寸法検出 | 通常、usvg 直接 | [MIT](https://docs.rs/crate/imagesize/0.15.0/source/LICENSE) |
| tiny-skia-path 0.12.0 | 描画経路の幾何 | 通常、usvg/tiny-skia 経由 | [BSD-3-Clause](https://docs.rs/crate/tiny-skia-path/0.12.0/source/LICENSE) |
| once_cell 1.21.4 | 初期化補助 | resvg/usvg の manifest では開発のみ。skrifa/read-fonts の通常経路は要精査 | [MIT](https://docs.rs/crate/once_cell/1.21.4/source/LICENSE-MIT) / [Apache](https://docs.rs/crate/once_cell/1.21.4/source/LICENSE-APACHE) |

上表の第三者版・ライセンス種別・原文ファイル名は各固定版の crates.io 配布
ソース `Cargo.toml` とアーカイブ内ファイルを照合した。tiny-skia の
[`png-format` 既定機能と `png` 通常依存](https://docs.rs/crate/tiny-skia/0.12.0/source/Cargo.toml)
も同じ方法で確認した。したがって `png` を resvg の開発依存だけとして
除外できない。一方、`proc-macro2`、`quote`、`syn`、
`bytemuck_derive` などのコンパイル行は、ビルド時の手続きマクロ候補であり、
行の存在だけでは配布 ELF にその原文通知が必要と断定できない。

## 再現と次の証拠

この検証器は配布パッケージ `diaglet` に含めない開発用ツールで、
標準ライブラリ `tomllib` のため Python 3.11 以降を要する。
製品の最低 Python 3.10 要件は変更しない。上流 v0.51.0 の
**ローカル** checkout を渡す。入力は UTF-8 とし、公式の `Cargo.lock` と
上記の正規化ログの SHA-256 を CLI 入口で照合する。ログは LF 改行を含む
**バイト列の完全一致**が必要で、CRLF 変換や行の削除は拒否する:

```sh
python scripts/check_resvg_notice.py /path/to/resvg-v0.51.0 docs/review/resvg-linux-x86_64-first-build.log
python -m unittest tests.test_resvg_notice
```

この検証は固定した公式入力、最初の 1 ビルド、既定機能、lock の版の整合だけを判定する。
抽出ログ以外の入力は取得しない。完全な通知を作る前に、75 件の
通常／ビルド／開発依存と機能・ターゲット別の経路、各原文と同梱すべき文面を
全件で照合する必要がある。凍結した `cargo tree --locked --offline` は
必要なクレートが**既にキャッシュされている場合だけ**補助に使う。
ビルド後の ELF 内の実際の組込みや静的リンク経路を別途確認する。
コンパイル一覧だけを組込み証明としない。古い Linux（ELF の glibc
シンボル最大 2.35 までという既報から最小版は推定不可）、他 OS、
日本語書体・欠字、署名、製品の通知完全性は未確認。#9、#31、#32 は別作業。

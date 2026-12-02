# NetExterior 開発・保守ガイド

この文書は開発、データの準備・更新、ビルド、公開の手順です。アプリの使い方と制約は [README.md](README.md) を参照してください。

## アプリの構成

React・TypeScript・Viteを使った2つのSPAを、別々のHTMLエントリから起動します。ラック配置は `index.html` → `src/main.tsx`、ポート案内は `ports/index.html` → `src/ports-main.tsx` です。各SPAは生成済みのカタログを読み込み、状態の共有・永続保存はしません。

- ラックの画面・3D表示は [src/App.tsx](src/App.tsx) と [src/RackScene.tsx](src/RackScene.tsx)、配置と集計のロジック・状態は [src/domain.ts](src/domain.ts) と [src/store.ts](src/store.ts) です。
- ポート案内の画面は [src/PortGuide.tsx](src/PortGuide.tsx)、定義の検証・検索は [src/portGuideData.ts](src/portGuideData.ts) です。
- 掲載選択は [data/catalog.json](data/catalog.json)、確認済み定義は [data/rack-devices/](data/rack-devices/) と [data/port-guides/](data/port-guides/) にあります。[src/generated/](src/generated/) のカタログは生成物です。
- カタログとポート定義の処理は [scripts/catalog.ts](scripts/catalog.ts) と [scripts/port-guides.ts](scripts/port-guides.ts)、画像やステンシルの処理は [scripts/](scripts/) のPythonスクリプトが担当します。

[INITIAL_SPEC.md](INITIAL_SPEC.md) は初期の設計案であり、現在の実装と異なる部分があります。

## 開発環境とビルド

Node.js 22.18以上が必要です。`.nvmrc` はNode 22を指定しています。初回は次の「カタログ取得・機種選択・SPAへの反映」を実行してください。画像変換器の準備は「Visio画像の準備」を参照してください。

既存の `.envrc` が必要な環境では、依存関係を取得する前に `source .envrc` と `export NODE_EXTRA_CA_CERTS="$SSL_CERT_FILE"` を実行してください。この環境ではNode 24が直接起動しないため、Node 22で動作を確認しています。

初回実行、依存関係が変更されたときに実行。

```bash
source ~/.nvm/nvm.sh
nvm use              # Node 22が未導入の場合は先に nvm install 22
npm ci
```

通常起動。

```bash
npm run dev
```

表示されたローカルURLで、次のアプリを開いてください。開発サーバーとビルドは共通です。

- `/`：ラック配置（`index.html` → `src/main.tsx`）。WebGL対応ブラウザが必要です。
- `/ports/`：ポート案内（`ports/index.html` → `src/ports-main.tsx`）。ラックの3Dコードは読み込まず、WebGLなしで利用できます。

ヘッダーのリンクは別SPAへのページ移動です。状態の共有・永続保存はなく、リンクで移動して戻ると初期状態になります。両方の作業状態を維持したい場合は、別々のタブで開いてください。

`npm run build` は `dist/index.html` と `dist/ports/index.html`、共通アセットを生成します。`npm run preview` でも同じURL構成で確認できます。配信時は `dist/` 全体を配置し、`/ports/` には `ports/index.html` を配信してください（すべてのURLをラック側のHTMLへ書き換えるSPAフォールバックは不要です）。サブパスに配信する場合は `npm run build -- --base=/netexterior/` のように指定すると、アプリ間リンクと画像URLにも反映されます。

### 開発サーバーで依存キャッシュの更新に失敗した場合

Viteで `EACCES: permission denied, rename .../.vite/deps_temp_... -> .../.vite/deps` が出ると、依存モジュールを配信できず、ブラウザに `504 (Outdated Optimize Dep)` が出ることがあります。まずこのプロジェクトの開発サーバーを `Ctrl+C` で停止し、プロジェクトのルートで生成キャッシュだけを削除して再起動します。

```bash
rm -rf node_modules/.vite
npm run dev
```

起動後にブラウザを強制再読み込みしてください。この環境では、所有者・書き込み権限に問題がない状態でも発生し、キャッシュ再作成後は両画面の表示とサーバー再起動を確認できました。再発する場合は、同じプロジェクトのViteが重複起動していないか、キャッシュの所有者・権限やファイルロックを確認してください。`sudo` でViteを起動したり、権限を一律に広げたりする必要はありません。

`GmailAcrobatFteCoachmark` や `content-script-*.js` の `showOneChild` はアプリ内の識別子ではなく、ブラウザ拡張機能由来と考えられます。504とは切り分け、拡張機能を無効にしたブラウザでも確認してください。

## GitHub Pagesでデモ公開

GitHub上の `netexterior` リポジトリを使い、`https://<ユーザー名>.github.io/netexterior/` に公開する場合の手順です。カタログと画像を準備したローカル環境でビルドします。

### 通常の更新

初回設定が済んでいれば、プロジェクトのルートの `main` ブランチで次の2段階に分けて実行します。GNU Make・Bash・nvmと、上記の開発環境（Node.js・依存関係）が必要です。

```bash
make deploy  # ローカル用・公開用ビルドと公開用コミットまで（pushしない）
make push    # 公開するタイミングで実行
```

[Makefile](Makefile) の `make deploy` はまず通常のローカル用 `dist/` とGitHub Pages用 `dist-pages/` をそれぞれビルドします。その後、`dist-pages/` だけを公開用worktreeにコピーしてコミットします。古いハッシュ名のアセットも削除し、差分がなければコミットを省略します。**pushは行いません。** `make push` は準備済みのコミットを `origin gh-pages` にpushするだけで、再ビルド・コミット・強制pushはしません。

- `make deploy`、`make build-pages`、`make preview-pages` は自動的に `nvm use` で `.nvmrc` のバージョンを選びます。nvmは `NVM_DIR` または既定の `~/.nvm` から読み込みます。nvmまたは指定バージョンが未導入の場合は停止するので、先にnvmを用意し、`nvm install` を実行してください。切り替えはMake内部だけで、呼び出し元のシェルには反映されません。`make push`、`make check-pages`、`make` のヘルプにはnvmは不要です。
- 既定の公開用worktreeは `../netexterior-pages`。別の場所なら `make deploy PAGES_WORKTREE=/path/to/netexterior-pages` と指定します。`make push` にも同じ `PAGES_WORKTREE` を指定してください。
- `make deploy` と `make push` は、公開先が同じリポジトリの `gh-pages` worktreeであることと、未コミット・未追跡・無視対象のファイルがないことを確認し、条件を満たさなければ停止します。自動的な削除・stash・ブランチ切り替えはしません。
- **ソース側は現在の作業内容（未コミットの変更も含む）をビルドします。** ソースのコミット・pushは行いません。公開したい内容か確認してから実行してください。
- いずれかのビルドが失敗した場合は公開用worktreeを変更しません。公開用ビルドが失敗した場合でも、先に完了した `dist/` は更新済みです。コピーやコミットの途中で失敗した場合は、公開用worktreeの `git status` を確認して変更を整理してから再実行してください。pushが拒否された場合は、認証やリモートとの差分を解決してから `make push` のみ再実行してください。

公開前に画面を確認したい場合は、次のコマンドを使えます。

```bash
make build-pages
make preview-pages
# 確認後、Ctrl+Cでプレビューを終了
make deploy
make push
```

`make check-pages` は公開先のチェックのみ、`make` はコマンド一覧を表示します。以下のnpmコマンドも引き続き利用できます。

```bash
npm run build:pages
npm run preview:pages
```

公開処理だけのテストは `node --test src/pagesDeploy.test.ts` で実行できます（`npm test` にも含まれます）。Git・GNU Make・Bashを使い、一時リポジトリとローカルのbareリポジトリで更新・停止条件・再試行を検証するため、GitHubにはpushしません。

公開用の出力先は `dist-pages/` です。プレビューでは表示されたURLの `/netexterior/` と `/netexterior/ports/` を確認してください。`make build-pages` は `dist-pages/` のみを更新し、`make deploy` は通常の `npm run build` と同じ `dist/` も更新します。通常の `npm run dev`、`npm run build`、`npm run preview` 自体は変更されません。リポジトリ名や公開パスを変更する場合は、`package.json` の両コマンドの `--base` を変更してください。

### 初回設定

このリポジトリでは、ソースを `main`、ビルド済みファイルを `gh-pages` に分けます。初回は `main` でビルドと表示確認をしてから、別の作業フォルダ（Git worktree）に、ソースの履歴を引き継がない `gh-pages` ブランチを作成します。現在のフォルダは `main` のままです。以下はすべて現在のプロジェクトのルートで実行します。

```bash
# main で実行
git switch main
npm run build:pages
npm run preview:pages
```

プレビューで `/netexterior/` と `/netexterior/ports/` を確認し、プレビューを `Ctrl+C` で終了してから続けます。カタログと画像の準備が済んでいない場合は、先にこのガイドの準備手順を完了してください。

初回のみ、以下の手順で未使用の隣接フォルダに公開用worktreeを作成します。

```bash
git worktree add --detach ../netexterior-pages main
git -C ../netexterior-pages switch --orphan gh-pages
cp -a dist-pages/. ../netexterior-pages/
git -C ../netexterior-pages add -A
git -C ../netexterior-pages diff --cached --stat
git -C ../netexterior-pages commit -m "Deploy GitHub Pages"
```

`git diff --cached --stat` の出力をコミット前に確認してください。`dist-pages/` の**中身一式**が公開用worktreeのルートにあり、`.nojekyll` も含まれていることを確認します。`dist-pages/` ディレクトリ自体は公開ブランチに追加しません。開発用フォルダで直接orphanブランチに切り替えると `.gitignore` がなくなり、`.env` や依存関係などを誤追加するおそれがあるため、公開専用のworktreeを使います。既に `gh-pages` や `../netexterior-pages` がある場合は初回コマンドを再実行せず、`git worktree list` で確認してください。

公開準備ができたときだけ、次のコマンドでpushします。

```bash
make push
```

GitHubの **Settings → Pages → Build and deployment** で **Deploy from a branch**、ブランチ `gh-pages`、フォルダ `/(root)` を選びます。

2回目以降は上記の `make deploy` で準備し、`make push` で公開できます。ソースコードやVSSXを公開用ブランチに置く必要はありません。

`.nojekyll` によりJekyllでの処理を省きます。GitHub側ではPagesの配信ワークフローが自動実行されますが、アプリのビルドはローカルで行います。`public/` 内のファイルは非掲載機種の画像も含めて出力にコピーされるため、公開前に `dist-pages/` の内容と[利用条件](README.md#visioステンシルの利用条件)を確認してください。GitHub Pagesは原則としてインターネットに公開されます。

## カタログ取得・機種選択・SPAへの反映

[data/catalog.json](data/catalog.json) は**スイッチ／シャーシ本体の候補一覧とSPAへの追加対象を指定するファイル**です。2026-12-01取得のVSSXには204マスターがあり、うち本体候補76件を一覧に含めます。背面・モジュール・ファン・ラックは掲載対象から除外します。本体の正面図1件が必ずしも独立した販売SKU1件とは限りません。

```bash
# この環境ではプロキシ解除とローカルCA証明書の設定が必要
source .envrc
source ~/.nvm/nvm.sh
nvm use
export NODE_EXTRA_CA_CERTS="$SSL_CERT_FILE"

# シードページの現行リンクを発見 → ZIP取得 → VSSX保存 → 本体一覧更新
npm run catalog -- sync
```

`sync` はページ上の「Catalyst 9000」ZIPリンクを検出します。リンクが0件・複数件なら推測せず停止します。ページ掲載の現行版を使用するもので、別サイトや未掲載版の探索はしません。取得URL・時刻・レスポンス情報・ZIP/VSSXのSHA-256を一覧に記録します。ZIPと取得ページは `data/visio/downloads/<ZIPのSHA-256>/`、VSSXは `data/visio/<ハッシュ接頭辞>-<元のファイル名>` に保存します。既存のVSSXは上書きしません。展開先を逸脱するパス、シンボリックリンク、重複パス、暗号化・過大なアーカイブを拒否します。VSSX内部は必要なXMLとEMFだけを読み、全ファイルを無差別に展開しません。旧形式のVSSは対象外です。

本体候補は、NameUが `C9` と3桁の数字で始まる機種名＋ `Front` の形式で、ハイフン区切りに `FAN`・`NM`・`LC`・`SUP`・`PWR`・`PSU`・`STACK` が含まれないものです。名称による判定なので、新しい命名形式の本体は自動的に含まれない場合があります。元の全マスターは下記の `ports list` で確認できます。

### 1. 一覧ファイルで対象を選択

対象の正面図（`kind: "front"`）の掲載設定を編集します。通常、手で変更するのは `include` だけです。

```json
{
  "id": "c9200-24t",
  "include": { "rack": true, "ports": true }
}
```

- `include.rack` / `include.ports` で各SPAへの掲載を独立して指定します。非掲載は `false`。どちらも0機種にすることもできます。
- `rearMaster` はラックSPAの背面画像として使うVisio図形のNameUです。正面画像とは別の図形で、複数機種が共通の背面図を使うことがあります。ポート案内のみの場合は不要です。
- `sync` は未指定（`null`／項目なし）の `rearMaster` を自動補完します。ラック対象の `prepare` でも、再ダウンロードなしで同じ補完を行い、成功時に一覧へ保存します。指定済みの値は上書きしません。
- 自動補完は、既存の確認済みラック定義、機種名の完全一致、共通図の命名（末尾の小文字 `x`／`xx`、数・型の `/` 区切り）の順で調べます。例えばC9200-24P／24Tは `C9200-24x Rear`、48P／48Tは `C9200-48x Rear` に対応します。SKUの大文字 `X` をワイルドカード扱いしません。候補が複数ある場合や見つからない場合だけ、`prepare` が理由と候補を表示して停止します。自動補完は命名からの対応付けであり、実機や電源構成の一致を保証するものではありません。SPAへの登録には従来どおり画像・定義のレビューが必要です。
- 手動指定が必要な場合は、次のコマンドで元VSSXの全マスターを確認してください。`<stencil.file>` は対象機種の `stencil.file` に置き換えます。一度指定すれば次回以降も保持されます。

  ```bash
  npm --silent run ports -- list --stencil "data/visio/<stencil.file>"
  ```

- `id` は小文字英数字とハイフンで指定し、選択機種間で一意にします。
- 新しい本体候補は既定で両方 `false`。初回一覧作成時のみ、既存の確認済み定義がある機種を引き継ぎます。再取得時は本体の選択・ID・背面指定を保持します。消えた本体も `available: false` で残し、選択されたままなら停止します。
- `stencil`、`metadata`、`available`、`kind` は取得側の情報です。寸法や確認結果を編集する場所ではありません。

### 2. 選択機種の画像・座標候補・レビュー用ひな型を生成

```bash
npm run catalog -- prepare
```

`data/visio-work/<id>/` にPNG・EMF・SVG、`candidate.json` を生成します。ポート対象では、画像全体の暗い矩形を走査してソケット候補を抽出します。現在は20〜100px幅、12〜100px高さ、RGB各成分48未満の連続領域を候補とするヒューリスティックです。既存4機種では24／48個の候補を検出できましたが、形状・解像度が異なる機種への汎用的な認識は保証しません。未検出・誤検出・不規則配置では既存の `ports scan` と目視確認を使って調整します。

C9200CX-12P-2XGH／12T-2X2Gでは候補15個のうち12個がダウンリンクで、残りにはアップリンクやその他の暗い部分が含まれます。候補数をそのままポート数として扱いません。

SVG内の文字と変換情報も抽出します。番号表記は分割・省略されるため、**文字と物理ポートの対応を自動確定しません**。候補の座標はソケット内部の暗い矩形であり、従来の選択枠より小さいことがあります。EMF内の画像が1枚でない機種など、未対応形式はエラーで停止します。

新規機種には `ports.recipe.json` / `rack.recipe.json` のひな型も生成します。規則的な矩形配置なら列・段・サイズを埋めますが、番号配列、命名規則、実機寸法などは未確認のままです。ひな型は編集作業を失わないよう再生成で上書きしません。元画像が更新されたときは、新しい `candidate.json` と照合してください。

**寸法の扱い**：製品番号・説明・VisioのRackUnitsプロパティと、図形Width/Heightのmm換算を一覧に抽出します。図形幅にはラック耳などを含み、筐体寸法ではありません。確認したステンシルから筐体の幅・高さ・奥行は取得できなかったため、`physicalDimensionsMm` は `null` です。奥行を正面画像から推測したり、未知の重量・電力を0で代用したりしません。

### 3. Cisco公式資料からラック仕様案を抽出（現在はC9200 24/48ポート）

`sync` と `prepare` のあと、公式データシートを取得して候補を作ります。

```bash
npm run catalog -- specs
# 選択中の1機種だけ処理する場合
npm run catalog -- specs --model c9200-24p
```

選択中でラックSPA対象のC9200-24P／24T／48P／48Tについて、Cisco公式データシートのポート数（表2）、筐体＋FEP＋ファン寸法（表10）、重量（表11）、測定条件付き参考電力（表17）を型番完全一致で抽出します。電力は115VAC/60Hz・PoE負荷なし・C9200-NM-4X1Gの「Weighted average Pw」を選び、電源定格とは分けて記録します。表の構造、単位、型番、候補行が想定と一致しない場合は停止します。Cisco以外へのリダイレクトは許可しません。

機種ごとに `data/visio-work/<id>/official-specs-<抽出内容SHA-256先頭12桁>.json` と `rack.official-draft-<同じハッシュ>.json` を作ります。前者には抽出した元の表行・列・値と取得ページのSHA-256を残し、取得時のHTMLも `data/visio-work/official-source/<ページSHA-256>.html` にローカル保存します。ページ内の動的な差分だけで抽出値が変わらない場合は同じ案を再利用し、仕様値が変われば別の案を作ります。後者にはVSSXのU数・画像・表示幅と公式仕様を合わせます。前面・背面画像、ケーブル余裕、実機との照合などは別途確認が必要です。既存の作業ファイルや `data/rack-devices/` は上書き・自動承認しません。同じハッシュ名の人手編集があれば停止します。

この段階ではLLMや外部AIサービスを使いません。C9200以外のシリーズ、C9200CX、ポート番号の対応付けは未対応で、標準出力の `skippedModels` で明示します。新しい公式資料の形式やシリーズを追加するときは、その表構造に対応した抽出器とテストが必要です。

### 4. 根拠を確認して定義を登録

- **ポート**：画像と公式資料で番号・上下段・CLI名・スロット・メンバー範囲を確認し、ひな型の不明値を埋めます。`evidence.status` を `diagram-only` にし、注意書きと公式URLを記録して `data/port-guides/<id>.json` に保存します。配置形式の詳細は後述の「ポート機種追加のパイプライン」を参照してください。
- **ラック**：対応C9200機種は上記の `rack.official-draft-*.json` を確認し、残りの機種は公式資料から筐体寸法・U数・重量・参考電力とその条件を確認します。`panelWidthMm` は画像の表示幅で、筐体幅とは別です。ケーブル余裕は明示した仮定値を使います。画像・背面構成の差異、出典URL、レビュー内容を記録し、確認後に `review.status` を `documented` にして `data/rack-devices/<id>.json` へ登録します。自動抽出案をそのまま本番定義にしないでください。
- 定義の `stencil.sha256` は確認したVSSX全体のハッシュです。一覧の取得元ハッシュと一致することを検査します。新しいVSSXで既存画像や仕様を変更した場合も再確認が必要です。画像・VSSXのSHA-256やレビュー状態を一括で自動承認するコマンドはありません。

選択中のC9200-24P／24T／48P／48Tのラック定義は、[Cisco公式データシート](https://www.cisco.com/c/en/us/products/collateral/switches/catalyst-9200-series-switches/nb-06-cat9200-ser-data-sheet-cte-en.html)の表2・10・11・17を調べて登録しました。例えばC9200-24Pは、筐体＋電源＋ファンの寸法445 × 44 × 391mm、重量5.5kg、PoE負荷なしの測定条件における参考電力53.14Wです。電源定格600Wとは異なります。図の構成差やケーブル余裕の仮定、重量・電力の条件は各定義に記録しています。C9200CXのポート定義は12個のダウンリンクのみを対象とし、アップリンクやPoE受電ポートは含めていません。

### 5. 両SPAへ反映・検査

```bash
npm run catalog -- generate
npm run catalog -- check
npm test
python3 -m unittest discover -s scripts -p 'test_*.py'
npm run build
```

`generate` は全選択機種の入力を検査してから、確認済みの画像を `public/visio-textures/` に配置し、`src/generated/rack-catalog.json` と `src/generated/port-catalog.json` を生成します。未選択機種はSPAカタログに含めません。選択を変更したら `prepare` → `generate` が必要です。個別の定義・旧生成物・画像ファイルは非掲載にしても削除しません。

`check` は選択、準備結果、VSSX・画像のハッシュ、レビュー済み定義、SPA生成物の一致を検査し、変更や未確認値があれば非ゼロ終了します。`npm run build` もこの検査を実行します。`sync` と `specs` 以外はネットワークを使いません。依存関係・VSSX・変換器・画像がローカルに必要です。配布サイト障害、認証・証明書エラー時に、古い取得結果を「最新」として黙って採用することはありません。既存ファイルは残るため、状況を確認して再実行できます。

**自動化される工程**：現行配布物の発見・取得・安全な展開、本体候補一覧と選択の保持、一意に対応する背面図の指定、画像変換、図形寸法・製品情報・文字・ソケット候補抽出、対応するC9200ラック仕様の出典付き候補作成、検査、両SPA用カタログ生成。**確認が残る工程**：機種選択、曖昧な背面との組合せ、C9200以外の公式資料からの仕様採取、物理番号・CLI名の対応、画像構成とケーブル余裕、実機との照合。外部AIサービスへの送信や `.env` の読取りは行いません。

## Visio画像の準備

正面・背面には、ユーザーが用意した `data/visio/Switches - Catalyst 9000.vssx` から生成した画像を使います。元のステンシルと生成画像はGit管理の対象外です。ビルド結果には生成画像が含まれます。利用条件は [README.md](README.md#visioステンシルの利用条件) を参照してください。

画像を再生成するにはPython 3、SVGを読み込めるFFmpeg、[libemf2svg](https://github.com/kakwa/libemf2svg) の `emf2svg-conv` が必要です。変換はlibemf2svg 1.8.1（コミット `3985cdaa6f70a05c4ab4a48233e577ca7a1d1e66`）で確認しました。この環境ではGit管理外の `.tools/libemf2svg/build/` にビルド済みで、抽出CLIが自動検出します。PATH上の変換器を優先し、`--converter` で明示指定もできます。

別環境でコンバーターを用意する場合はCMake、C/C++コンパイラー、make、およびlibpng・FreeType・Fontconfig・libxml2の開発用ライブラリが必要です。詳細はリンク先の手順を参照してください。この環境のCMakeは `.venv` に導入済みです。

```bash
# 未導入の環境で一度だけ実行（.tools/libemf2svgが既にある場合はclone不要）
git clone --branch 1.8.1 --depth 1 https://github.com/kakwa/libemf2svg.git .tools/libemf2svg
cmake -S .tools/libemf2svg -B .tools/libemf2svg/build -DCMAKE_BUILD_TYPE=Release
cmake --build .tools/libemf2svg/build --parallel 2

# ラック用4画像と、同じステンシルのポート機種定義にある正面画像を生成
python3 scripts/extract_visio_images.py
```

画像は `public/visio-textures/` に生成されます。Viteはこのフォルダをビルド時にコピーするので、画像を生成してから `npm run build` を実行してください。ビルドはポート定義と画像の寸法・ハッシュの一致も検査します。変換環境やステンシルが変わってハッシュが不一致になった場合は、画像と座標を目視確認してから定義を更新してください。自動的に新しい画像を承認する処理はありません。

必要な画像がない、または読み込めない場合は、それを使う3D表示やポート案内にエラーが出ます。生成後はページを再読み込みしてください。`--stencil` で元ファイルの場所を変更できます。変換時は一部の不正なSVG変換指定を補正していますが、Visio上の表示との完全一致は未検証です。

C9300-24Pの正面画像にはC9300-NM-2Q、C9300-48PにはC9300-NM-8Xが描かれています。提供VSSXの204マスターを確認した範囲では、両機種の正面図は各1種類で、モジュールなしの別画像は見当たりませんでした。モジュール単体の図形はありますが、本体正面図はモジュール込みの1枚のEMFで、独立したVisio図形として取り外せません。モジュールなし表示には別画像の入手か画像加工が必要です。当面は制限事項として扱い、加工・モジュール選択機能は未実装です。

確認用コマンド:

```bash
npm test
python3 -m unittest discover -s scripts -p 'test_*.py'
npm run build
```

## ポート機種追加のパイプライン

以下は個別機種の調査・定義作成に使う補助CLIです。SPA掲載の選択と反映には上記の `catalog` を使います。CLIはリポジトリのルートで実行します。`npm --silent run ports -- ...` を使うとnpmの見出しを省略できます。`list` / `inspect` / `scan` / `generate` / `check` はJSONを標準出力へ返し、エラー時は標準エラーと非ゼロ終了コードで停止します。`extract` は外部変換器の進捗ログを返します。

### 1. 候補機種の発見と画像抽出（CLI）

```bash
npm run ports -- list
# 別のVSSXを調べる場合: --stencil "data/visio/別のファイル.vssx"

# 定義ファイルを作る前でも、正確なNameUを指定して1画像を抽出できる
python3 scripts/extract_visio_images.py \
  --master "C9300-24P Front" --filename c9300-24p-front.png
```

### 2. 座標候補・画像情報の取得（CLI）と対応関係の判断（人・AI）

```bash
npm run ports -- inspect --image public/visio-textures/c9300-24p-front.png
npm run ports -- scan --image public/visio-textures/c9300-24p-front.png \
  --y 75 --x-start 900 --x-end 1810 --min-width 40 --max-width 70
```

`inspect` は画像寸法とSHA-256を返します。`scan` は指定した水平線の暗い区間を走査し、ソケットのX座標と幅の**候補**を返します。FFmpegを使用し、追加の画像認識ライブラリは不要です。`--x-end` は範囲の右端を含まず、`--threshold` の既定値は48です。走査線・範囲の選択、上下のY座標と高さ、ポート番号の上下・左右の順序、CLI名、出典の解釈は現状、人・AIが確認します。候補の検出だけでは対応関係を確定しません。

今回のC9300-24Pは、固定ポートが右側2群にあるため、48ポート機の左半分の座標は流用していません。

2段配置では、`--compare-y` で下段も同じ条件で走査し、`--expected-columns` で各段の期待列数（固定ポート数の半分）を検査できます。下段のYは `--y` より大きい値を指定します。

```bash
# 各画像の抽出後、C9200の上下段を比較する
npm run ports -- scan --image public/visio-textures/c9200-24p-front.png \
  --y 75 --compare-y 140 --expected-columns 12 \
  --x-start 950 --x-end 1810 --min-width 40 --max-width 70
npm run ports -- scan --image public/visio-textures/c9200-48p-front.png \
  --y 75 --compare-y 140 --expected-columns 24 \
  --x-start 120 --x-end 1810 --min-width 40 --max-width 70
```

上下段の候補数・X座標・幅が完全一致した場合だけ、従来の出力に `comparison`（下段のYと候補）と定義に転記できる `columnX` を追加します。期待列数の不一致、未検出、上下段の不一致はJSONを出さずエラー終了します。`--expected-columns` は1段走査でも使用でき、どちらのオプションも省略すれば従来どおりです。走査線のYはソケット内部の位置であり、選択枠の上端Yではありません。上下段の一致は番号順やCLI名の正しさを保証せず、定義・ハッシュを自動更新しません。

### 3. 機種定義の作成と生成（判断は人・AI、展開はCLI）

[data/port-guides/](data/port-guides/) のJSONが編集元です。[C9300-24Pの定義](data/port-guides/c9300-24p.json)を例に、ID、ステンシルのファイル名・NameU、確認した画像の寸法・ハッシュ、ポート数、命名規則、座標、出典と注意書きを記録します。ファイル名は `<id>.json`、画像名は `<id>-front.png` です。

定義の形式は **version 2** です。`columnX` は左から順の列座標、`rows` は上から順の段で、各 `y` は選択枠の上端、`portNumbers` はその段の左から順のポート番号です。番号は機種の図面・資料を確認して明示します。1段以上の配置と、段ごと・列ごとの異なる番号順に対応し、番号が連続していなくても検索できます。座標と共通の `width` / `height` は画像のピクセル単位です。

```json
{
  "columnX": [100, 170],
  "rows": [
    { "y": 56, "portNumbers": [1, 2] },
    { "y": 124, "portNumbers": [3, 4] }
  ],
  "width": 59,
  "height": 45
}
```

各段にすべての列があり、全ポートが同じサイズ・インタフェース種別・スロットである形式のみ対応しています。各 `portNumbers` の要素数は `columnX` と一致し、番号は正の整数（1〜8192）で重複できません。段の順序・重なり・番号・数・画像範囲も検査します。列が段によってずれる配置、サイズや速度の混在、アップリンクなどは無理に当てはめず生成処理を拡張する必要があります。確認状態は `diagram-only`（図面読取・実機未照合）のみを扱います。旧形式のversion 1はそのまま読み込めません。`rows` に番号順を明示してversion 2へ変更し、画像と座標を確認してから再生成してください。

```bash
# 定義がある機種は、機種IDだけで画像を再抽出できる
npm run ports -- extract --model c9300-24p
npm run ports -- generate --model c9300-24p
npm run ports -- check
```

`extract` / `generate` の `--model` を省略すると全ポート機種を処理します。`extract` は定義に記録したVSSXを `data/visio/` から読みます。`generate` は入力と画像を検査し、[src/generated/port-guides/](src/generated/port-guides/) にポートごとの個別検証用データを生成します。生成先は直接編集しません。このフォルダはSPAの直接の入力ではありません。SPAは `catalog generate` が選択機種だけをまとめたカタログを読みます。対応済みの配置形式なら機種追加ごとの画面コード変更は不要です。

### 4. 検査・画面確認

```bash
npm run ports -- check
npm test
python3 -m unittest discover -s scripts -p 'test_*.py'
npm run build
npm run dev
```

`check` は全機種を対象に、ポート数と列数、座標の重複・順序・画像範囲、画像の寸法・ハッシュ、編集元と生成物の一致、余分／不足した生成機種を検査します。**検査成功は物理ポートとCLI名の正しさを保証しません。** 最後にポート案内で番号の重なり・上下段・端のポート・検索結果を確認し、必要に応じて実機と照合します。機種定義と生成JSONは管理対象ですが、ステンシル・画像・変換器はローカル利用のままです。

## 機種追加・自動化の検証結果（2026-11-30）

以下の検証結果と次の中断時点の記録は当時のものです。現在の掲載機種や仕様は [README.md](README.md) と生成済みカタログを参照してください。

- [C9200-24P](data/port-guides/c9200-24p.json) / [C9200-48P](data/port-guides/c9200-48p.json)をポート案内に追加し、対応機種は4機種になりました。既存の配置形式を利用し、画面コードは変更していません。ラックのカタログは2機種のままです。
- 各画像を個別に抽出・走査しました。24Pは右側2群の12列、48Pは4群の24列で、上段が奇数・下段が偶数です。C9300の座標は流用していません。公式資料で固定24/48ポート、GigabitEthernet / Gi、スロット0、スタック最大8台を確認しました。画面の表示上限は従来どおり6台です。
- **今回自動化した工程**：2段の走査を1コマンドにまとめ、上下段の候補数・X座標・幅の一致と期待列数を検査し、`columnX` 配列を出力します。2機種で計4回の個別走査と手動比較を、計2回の比較付き走査に置き換えられました。
- **引き続き人・AIが判断する工程**：候補機種の選定、走査線・範囲・閾値の選択、選択枠のY座標・幅・高さ、物理番号順とCLI名の照合、定義JSONの作成、画像・ハッシュの承認です。今回の走査幅は58〜59pxで、図面確認後に共通59pxの選択枠を採用しました。完全自動の機種追加や実機照合を実現したものではありません。
- **検証**：全4機種の `check`、Nodeテスト18件、Pythonテスト6件、型検査・ビルドが成功しました。ビルドにはチャンクサイズと依存ライブラリの `use client` に関する警告が残っています。CLIテストはFFmpegを使った合成画像で、上下段一致、座標・幅・列数不一致、期待列数、範囲外入力、未検出、従来の1段出力を検査します。
- **画面確認**：C9200両機種の全選択枠の中心がソケット内部にあること、上下段・端の番号、検索・クリック、1台/6台表示、台数減少時の選択解除、範囲外・アップリンク検索のエラーを確認しました。390px幅・200%拡大でメンバー6の末尾ポートへスクロールでき、画面切替後も状態を保持します。既存C9300両機種の表示と末尾ポート検索も確認済みです。

## 前回の中断時点の記録（2026-11-27）

### 完了したこと

- ラック配置MVPの有用性を確認済み。ラックのカタログはC9300-48P / C9350-24Tの2機種です。
- ポート案内はC9300-48P / C9300-24Pに対応。Visio正面画像と物理ポート・インタフェース名の対応を表示します。
- 同じ機種の1〜6台スタック表示、メンバーを指定した検索、対象への上下左右スクロール、100〜200%の共通拡大を実装済みです。上からメンバー1〜6を割り当てる表示上の仮定です。
- 機種追加工程を `list` / `extract` / `inspect` / `scan` / `generate` / `check` のCLIに整理済み。C9300-24Pの追加で実行確認しました。対応済みの配置形式なら定義JSONの追加で画面に反映されます。
- 機種追加時にNodeテスト16件・Pythonテスト6件とビルドが成功。スタック表示追加後は関連Nodeテスト8件とビルドが成功し、両機種の1〜6台表示、検索・クリック、台数減少時の選択解除、画面切替時の状態保持、モバイル幅での200%拡大、画像エラー時の操作無効化をブラウザで確認しました。

### 次回のテーマ：できるだけ自動化して機種を増やせるか試す

機種追加パイプラインを起点に、次の未対応Catalystを追加する過程で、手作業をさらに減らせるか検証します。次の機種と追加台数は未選定です。

1. 提供VSSXのマスター一覧から候補を選び、既存CLIで画像抽出・画像情報取得・座標候補の走査を行う。
2. 公式資料と図面から、ポート数・物理番号の順序・インタフェース命名規則・座標を確認する。現状、走査線や領域の選択、定義JSONの作成、対応関係の判断は人・AIが担当している。
3. 繰り返し必要になる作業を見極め、必要な部分だけCLI化・共通化する。既存の座標や番号順を別機種へ無検証で流用しない。
4. 定義から生成し、全件の `check`、関連テスト、ビルド、画面での位置・検索確認まで実施する。自動化できた工程と、判断が残った工程を記録する。

正確性を保証しない方針、公式スペック優先、実機未照合の明示は継続します。画像の暗い領域を検出することと、正しいインタフェース名を確定することは別です。画像ハッシュの更新も自動承認せず、画像と座標の再確認を伴うものとします。拡張モジュールなし表示への対応は、現時点では次回の作業に含めていません。

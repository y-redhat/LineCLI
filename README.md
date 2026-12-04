# LineCLI

Termux/Android から LINE OpenChat (Square) を操作する Node.js コマンドラインツールです。LINEJS を利用して、チャット一覧、メンバー確認、メッセージ送受信、ローカルログの閲覧などを行います。

> **注意:** これは APK ではありません。Android 版 Termux 上で実行する CLI です。LINE の利用規約・関連ルールに従って利用してください。自動送信や管理操作はアカウント制限につながる可能性があります。

## 必要なもの

- Android 端末と Termux
- Node.js 22.18 以降（22.18+ / 24.11+ / 26+ の偶数メジャー版）
- LINE アカウント。初回起動時に QR ログインします

Node.js の対応版は利用する LINEJS の要件に基づきます。Termux のパッケージ提供状況は端末・配布元により異なる場合があります。

## Termux へのインストール

Termux は信頼できる配布元からインストールしてください。Termux で次を実行します:

```bash
pkg update
pkg install -y git nodejs-lts
```

このリポジトリを取得してセットアップします:

```bash
git clone https://github.com/y-redhat/LineCLI.git
cd LineCLI
bash setup.sh
```

`setup.sh` は Node.js のバージョンを確認し、npm 依存関係をインストールして `linecli` コマンドを `$PREFIX/bin` に登録します。対応する Node.js が無い場合はセットアップがエラーで終了します。

Git を使わずに GitHub で公開中の `main` ブランチのソースアーカイブを取得する場合は、次のようにダウンロードして展開します:

```bash
curl -fL -o LineCLI-main.tar.gz https://github.com/y-redhat/LineCLI/archive/refs/heads/main.tar.gz
tar -xzf LineCLI-main.tar.gz
cd LineCLI-main
bash setup.sh
```

このアーカイブにはソースコードが含まれます。実行には対応する Node.js、ネットワーク接続、および `setup.sh` による依存関係のインストールが必要です。タグ付きの過去版を取得する場合は「バージョン履歴と過去版」を参照してください。

## 初回ログインと起動

```bash
linecli
```

初回はログイン方法のメニューで `1`（QR）または `2`（メール・パスワード）を明示的に入力してください。空入力ではQRログインへ進まず、エラーを表示して終了します。メニューが操作できない場合は `linecli login --email` を使えます。パスワード入力は画面に表示されず、保存もしません。LINEJSがログイン用の認証情報を `~/.line-cli/linejs-storage.json` に保存します。次回以降は保存済みの認証情報を使って復元を試みます。ローカルの受信ログも `~/.line-cli/` に保存されるため、共有端末ではこのフォルダを他人に見られないようにしてください。

メール・パスワードでログインする場合は、初回起動時または `linecli login` 実行時に `2` を選び、メールアドレスとパスワードを入力します。メニュー入力がうまく動作しない場合は `linecli login --email` を実行すると、選択メニューを介さずメールアドレス入力に進めます。メールアドレスは表示入力、パスワードは非表示入力です。LINEJSが追加のPIN確認を求めた場合は、画面の案内に従ってください。

認証トークン取得後のプロフィール確認 (`getProfile`) がHTTP 404になった場合、警告を表示してプロフィール未確認のままセッションを続行します。この場合、認証トークンが利用可能かは後続のLINE API操作で確認してください。`note` はLINEJSのプロフィールMIDを必要とするため、プロフィール確認が成功するまでは作成できません。

`linecli` を引数なしで起動すると `linecli>` の対話プロンプトが開きます。利用可能なコマンドは `help` で確認できます。プロンプトを閉じるには `exit` を入力します。

保存済みログインで通常起動した場合はログイン方法を聞かず、すぐ対話プロンプトが開きます。ログイン方法を選び直す場合は、対話プロンプト内ではなくTermuxのシェルで `linecli login` を実行してください。保存済みのLINEJSストレージは通常ログインでは消去されません。

```bash
linecli login
linecli login --email
```

## コマンド

以下は対話プロンプト内で実行します。

| コマンド | 説明 |
|---|---|
| `chats` | 参加中のOpenChatを一覧表示 |
| `chat <名前またはMID>` | チャットの名前とMIDを確認 |
| `members <名前またはMID> [件数]` | メンバーを表示（件数の既定値は200） |
| `send <チャット> "<本文>" [件数] [間隔ms] [並列数] [--E]` | セキュリティコード付きメッセージを送信。`--E`で本文をランダムに並べ替え |
| `note <チャット> "<本文>" [--E]` | OpenChatのノートを作成。`--E`で本文をランダムに並べ替え |
| `logs <チャット> [件数]` | この端末に保存された受信ログを表示 |
| `ai [--model ID] <指示>` | Groqエージェントが確認しながら、許可されたCommandを順番に実行 |
| `ai --H [--model ID] <作成内容>` | 限定された作業領域で新しいコード案を作成する |
| `ai --models` | 利用可能なGroqモデルIDを表示 |
| `aibot [--model ID] [--T|--Q] [--S|--L] [--P] [チャット名またはMID]` | 指定チャット、または確認後に全チャットでAI応答を開始 |
| `aibot-stop` | AIボットを停止 |
| `flow <file.lflow> [--model ID]` | 専用DSLスクリプトを実行・監視開始 |
| `flow-stop` | 対話モードで実行中のflowを停止 |
| `listen` | OpenChatの受信を開始 |
| `listen-stop` | 受信を停止 |
| `probe square` | Square関連APIメソッドを表示 |
| `probe chat` | 参加中チャットのAPI情報を表示 |
| `probe message` | 次に受信したメッセージのAPI情報を表示 |
| `purge [チャットMID]` | ローカル保存ログを削除。MID省略時は全件削除 |
| `help` | ヘルプを表示 |
| `exit` | 終了 |

### Groq AI機能

Groq APIキーは対話プロンプトの外で登録します。入力したキーは表示されず、`~/.line-cli/keys.json` にユーザー専用権限で保存されます。削除する場合は `linecli groq-key --clear` を実行してください。

```bash
linecli groq-key
```

`ai --models` でGroq APIキーから利用可能なモデルを確認し、`--model <ID>` で `ai`、`ai --H`、`aibot` ごとに選択できます。省略時は `openai/gpt-oss-20b` を使います。

通常の `ai` エージェントは参加中チャットの一覧・情報・ローカル受信ログを確認できます。明示的に依頼されたメッセージ送信は、内容を表示してから確認を求めます。キック・退出・削除などの管理操作やシェル実行は許可されません。

`ai --H` は新しいCommand/関数のコード案を作るモードです。`package.json` のあるプロジェクト内で実行してください。指示文はGroqへ送信されるため、秘密情報を含めないでください。作業ディレクトリ内の限定されたソースファイル、Node.js/OSの基本情報、インストール済みLineJSの型定義や公式ドキュメントを必要な範囲だけ参照できます。選んだソースファイルの内容をGroqへ送る前に、ファイルごとに確認を求めます。作成したコードは構文検査後に `src/ai-generated/` へ保存できますが、保存前にコード全体の確認が必要です。生成コードは自動実行・Command登録されないため、レビューしてから手動で組み込んでください。`AI,readme!.txt`、認証情報・秘密ファイルは読み取り対象外です。任意URLへのアクセスや任意シェルコマンド実行はできません（検査はコードを実行しないNode.js構文確認のみ）。

`aibot` は指定チャットだけを対象にできます。チャット名/MIDを省略すると全チャットが対象となり、開始前に警告と `AIBOT ALL <件数>` の入力確認が表示されます。既定ではメンション・返信を優先し、それ以外は所有者に関係すると判定された場合だけ返信します。自発返信は全対象チャットを通じて最大3分に1回です。

反応モードは `--T` と `--Q` から選びます:

- `--T`（積極的）: メンション・返信への応答は通常どおり判定し、それ以外のメッセージは最大30秒に1回、各メッセージ25%の確率でAIに判定させます。話題に自然に参加できると判断した場合は、所有者に直接関係しない雑談にも相づちやツッコミを返すことがあります。無理に毎回割り込む設定ではありません。
- `--Q`（静か）: 自発返信は行いません。自分宛てのメンションまたは自分への返信だけを判定し、所有者が確実に答えるべき内容でなければ返しません。

回答スタイルは `--S` と `--L` から選びます:

- `--S`（ショート）: 一言または短い一文を優先します。回答は最大80文字（書記素単位）です。
- `--L`（ロング）: 背景や手順を含めて、正確で詳しい説明をします。分からないことは推測せず、不明だと伝えます。回答は最大700文字（書記素単位）です。

`--P`（人間味）は口調を自然にし、回答を文ごとの短いメッセージに分けて送ります。`--P` を付けた場合に限り、各メッセージに `[SEC:...]` コードを付けません。`--L --P` の組み合わせでは最大5通、それ以外の `--P` は最大3通です。AIが人間だと偽ったり、実体験があると装ったりはしません。

モードを組み合わせられます。`--T` と `--Q`、`--S` と `--L` はそれぞれ同時指定できません。オプションはチャット名の前後どちらにも置けます:

```text
aibot "チャット名" --T --P
aibot --Q --S "チャット名"
linecli aibot "チャット名" --T --L
```

AIボットの受信内容はローカルログへ保存しません。停止は `aibot-stop` または Ctrl+C です。

### flow DSL

`flow`は既存Commandの文字列を組み合わせる機能ではなく、LineCLI専用の小さなスクリプト言語です。JavaScript評価、シェル実行、任意のファイル・ネットワークアクセスはありません。UTF-8の`.lflow`ファイルを作り、対話モードまたは単発コマンドから実行します。ファイルサイズは64,000 bytesまでです。

```text
let rooms = openchats()
for room in rooms {
  if room.name contains "相談" {
    print room.mid
  }
}

watch "チャット名" {
  if message.text contains "営業時間" {
    let recent = history(message.chat.mid, 5)
    let context = {
      question: message.text,
      recent_messages: recent,
      policy: "営業時間は平日です"
    }
    let answer = ai("質問に短く回答してください", context)
    print answer
  }
}
```

#### 文の書き方

1文は改行または`;`で区切ります。`#`から行末まではコメントです。ブロックは`{`と`}`で囲みます。

| 文 | 書式 | 説明 |
|---|---|---|
| 変数を作る | `let 名前 = 式` | 同じスコープ内で同じ名前は再定義できません |
| 変数を更新 | `set 名前 = 式` または `名前 = 式` | 定義済みの変数を更新します |
| 値を表示 | `print 式` | CLIに値を出力します |
| 条件分岐 | `if 条件 { ... } else { ... }` | `else if`も使えます |
| 回数ループ | `repeat 回数 times { ... }` | `times`は省略可能。回数は0〜100の整数です |
| 条件ループ | `while 条件 limit 上限 { ... }` | 上限は1〜100の整数。上限までに条件がfalseにならない場合はエラーです |
| 配列ループ | `for 名前 in 配列 { ... }` | 配列の各要素を順番に処理します。最大200要素です |
| 受信監視 | `watch 対象 { ... }` | ファイル最上位でのみ使えます。受信ごとにブロックを実行します |

ループ内の`iteration`は0から始まる現在の繰り返し番号です。`for`では指定した要素変数も使えます。ループや条件ブロック内で作った`let`変数はそのブロック内のスコープに属します。`set`は親スコープで定義済みの変数も更新できます。

#### 値と式

| 値 | 例 |
|---|---|
| 文字列 | `"こんにちは"`、`"改行\n次の行"` |
| 数値 | `3`、`2.5` |
| 真偽値・空値 | `true`、`false`、`null` |
| 配列 | `["a", "b"]` |
| オブジェクト | `{name: "相談", limit: 5}`、`{"chat-name": "相談"}` |
| 変数・プロパティ | `rooms`、`room.name`、`message.chat.mid` |
| 配列の要素 | `rooms[0]` |
| 組み込み関数 | `count(rooms)` |

識別子（変数名など）は英字または`_`で始まり、英数字と`_`を使えます。文字列は二重引用符で囲み、JSON形式のエスケープ（例: `\n`、`\"`、`\\`）が使えます。配列とオブジェクトの要素はカンマで区切ります。オブジェクトのキーは識別子または二重引用符で囲んだ文字列です。

| 優先順位 | 演算子 | 用途 |
|---:|---|---|
| 1（低） | `or` | 論理OR |
| 2 | `and` | 論理AND |
| 3 | `==` `!=` `<` `<=` `>` `>=` `contains` | 比較・包含判定 |
| 4 | `+` `-` | 加算・減算。`+`は文字列同士の連結にも使えます |
| 5 | `*` `/` `%` | 乗算・除算・剰余 |
| 6（高） | `not` `-`（単項） | 論理否定・符号反転 |

括弧で評価順を指定できます。`contains`は左辺が文字列なら部分文字列を、配列なら要素を検索します。`==`/`!=`は厳密比較（型変換なし）、大小比較は数値同士に対応します。`and`、`or`、`not`と`if`/`while`では、`false`、`null`、`0`、空文字列をfalseとして扱います。0による除算・剰余はエラーです。

#### 組み込み関数

| 関数 | 戻り値・制約 |
|---|---|
| `openchats()` | 参加中のチャットを`[{name, mid}, ...]`として返します |
| `count(値)` | 文字列の長さまたは配列の要素数を返します |
| `history(チャット, 件数)` | ローカル受信履歴を`[{ts, from, text}, ...]`で返します。件数は1〜30。チャットには名前、MID、または`{mid: ...}`を指定できます |
| `sleep(ミリ秒)` | 指定時間待機します。0〜60,000の整数。停止時は待機も中断します |
| `ai("指示"[, コンテキスト[, ["ツール名", ...]]])` | Groqに指示と任意のコンテキストを送り、応答テキストを返します |

AIを使うスクリプトは、実行前にGroq送信の警告と`FLOW RUN <ファイル名>`の確認が表示されます。コンテキストにはスクリプトが選んだ値だけが送られます。AIにツールを使わせるには、3番目の引数に許可リストを明記します。利用可能な名前は`list_chats`、`chat_info`、`recent_messages`、`send_message`です。ツールは`watch`内で対象チャットを指定した場合だけ利用できます。送信先も監視対象チャットに限定され、AIが送信を選んだ場合のみ実行されます。ツール引数は通常の変数ではなく、文字列リテラルの配列で書きます。

```text
watch "サポート" {
  if message.text contains "問い合わせ" {
    let context = {question: message.text, recent: history(message.chat.mid, 5)}
    let result = ai("必要なら短く回答してください", context, ["recent_messages", "send_message"])
    print result
  }
}
```

#### 受信監視とイベント値

対象をチャット名またはMIDで明示します。複数対象は配列で指定できます（チャット情報オブジェクトも指定可能）。

```text
let rooms = openchats()
watch [rooms[0], "別のチャットMID"] {
  print message.chat.name
  print message.text
}
```

受信イベント内で使える`message`は次の値を持つオブジェクトです: `message.text`（本文）、`message.chat.name`、`message.chat.mid`、`message.from`（送信者MID）、`message.timestamp`（受信時刻）。自分が送ったメッセージはイベント対象外です。

全チャットを監視するときだけ`watch all { ... }`と記述でき、起動時に警告と`FLOW ALL <件数>`の入力確認が表示されます。`watch openchats()`や参加中全チャットを列挙した配列で暗黙に全チャットへ広げることはできません。

安全のため、1スクリプト最大10個の`watch`、イベントあたり最大1,000実行ステップ、最大20件の受信キューを設定しています。ループ回数は最大100回、配列は最大200件です。AI呼び出しはイベントあたり5回・1分10回まで、AI送信はイベントあたり3件・1分5件までで、送信間隔は3秒以上です。AI呼び出し・送信の分間制限は実行中プロセス内で適用されます。チャット本文は信頼できない入力として扱ってください。スクリプトが`watch`を含む場合は受信を継続します。対話モードでは`flow-stop`、単発起動ではCtrl+Cで停止できます。

### 使用例

```text
linecli> chats
linecli> members "チャット名"
linecli> send "チャット名" "こんにちは"
linecli> send "チャット名" "こんにちは" --E
linecli> note "チャット名" "お知らせです"
linecli> listen
```

チャット名や本文にスペースがある場合は引用符で囲みます。メッセージとノートには毎回、英数字と記号を含む20文字の`[SEC:...]`コードが末尾に付きます。`--E`を付けると本文の文字をランダムに並べ替えます（暗号化・秘匿化ではありません）。複数件送信など一部の操作では確認が表示されます。

### メンバーのキック・退出・削除

これらの操作は影響範囲が異なり、取り消せない場合があります。操作対象を確認してから使用してください。操作時にMIDを含む文字列の入力確認が必要です。

```text
linecli> kick "チャット名" "メンバー名またはMID"
linecli> kick "チャット名" ALL
linecli> leave-chat "チャット名またはMID"
linecli> delete-chat "チャット名またはMID"
linecli> leave-square "チャット名またはMID"
linecli> delete-square "チャット名またはMID"
```

- `kick` はリンク先OpenChatから指定メンバーを退出させます。メンバー名は完全一致で解決され、同名が複数いる場合はMID指定が必要です。
- `kick ... ALL` は自分以外を順番に対象とします。APIエラーが発生したら残りの処理を停止します。
- `leave-chat` は自分がトークから退出します。
- `delete-chat` はトーク自体の削除を試みます。
- `leave-square` はOpenChat全体から自分が退出します。
- `delete-square` はOpenChat全体の削除を試みます。

必要な権限は LINE サーバー側で判定されます。権限がない操作は失敗します。操作結果を確認せずに繰り返さないでください。

## 引数付きで実行

`chats`、`chat`、`members`、`send`、`note`、`logs`、`ai`、`aibot`、`flow`、`probe`、`listen` は引数付きの単発コマンドとしても実行できます:

```bash
linecli login
linecli chats
linecli chat "チャット名"
linecli members "チャット名" 200
linecli send "チャット名" "こんにちは" 1 300 4
linecli send "チャット名" "こんにちは" 1 300 4 --E
linecli note "チャット名" "お知らせです" --E
linecli logs "チャット名" 50
linecli ai "参加中のチャットを確認して、直近の話題を要約して"
linecli ai --models
linecli ai --model openai/gpt-oss-20b "チャット一覧を確認して"
linecli ai --H --model openai/gpt-oss-20b "このプロジェクト用の簡単なヘルパーを作る"
linecli aibot --model openai/gpt-oss-20b "チャット名"
linecli aibot --model openai/gpt-oss-20b
linecli flow automation.lflow --model openai/gpt-oss-20b
linecli probe square
linecli listen
```

キック・退出・削除の確認付き操作は、対話プロンプト内で実行してください。

## トラブルシューティング

- **Node.js のバージョンエラー:** `node --version` を確認し、対応版のNode.jsをTermuxからインストールしてください。
- **`linecli: command not found`:** `bash setup.sh` をもう一度実行し、Termuxを再起動するか `export PATH="$PREFIX/bin:$PATH"` を実行してください。
- **依存関係のエラー:** プロジェクトのディレクトリで `npm install` を実行してください。
- **ログイン復元エラー:** 保存トークンが失効している可能性があります。表示された案内に従って再ログインしてください。
- **AIボットのGroq API 400（JSON検証）:** 最新版へ更新し、`ai --models` で利用可能なモデルを確認してください。`openai/gpt-oss-20b` と `openai/gpt-oss-120b` はGroqのstrict JSON Schema対応モデルです。エラーに `failed_generation` が表示された場合、生成内容の先頭160文字が含まれることがあります。会話由来の内容を含む可能性があるため、共有前に確認してください。
- **別のログイン方法を選びたい:** 保存済み認証情報で自動ログインされる場合は、アプリの設定データを確認したうえで、必要なら`~/.line-cli/linejs-storage.json`を削除して再起動してください。削除すると保存済みセッションも消えます。

## 更新

Termuxでプロジェクトをcloneしたディレクトリに移動して、最新の公開版を取得します:

```bash
cd ~/LineCLI
git pull --ff-only origin main
npm install
bash setup.sh
```

`git pull --ff-only` がローカル変更のため失敗した場合、変更内容を確認してから対処してください。認証情報はプロジェクト内ではなく `~/.line-cli/` に保存されるので、通常の更新では消えません。

## バージョン履歴と過去版

バージョンごとのソースはGitタグから取得できます。過去版を使う場合は、clone先のディレクトリで次を実行してください:

```bash
git fetch --tags origin
git switch --detach v1.0.1
bash setup.sh
```

### v3.0.0 の変更点

- AIボットに積極的（`--T`）・静か（`--Q`）、短文（`--S`）・詳細（`--L`）、自然な口調で分割返信する `--P` を追加しました。各オプションは組み合わせて指定できます。制約と例は「[Groq AI機能](#groq-ai機能)」を参照してください。
- Groqの既定モデルを `openai/gpt-oss-20b` に変更し、対応モデルではボット判定にstrict JSON Schemaを使います。
- プロフィールMID未取得時のノート作成を、Timeline呼び出し前に明示的なエラーで止めるようにしました。
- REPL終了時に閉じたreadlineへ再度promptする問題を修正しました。
- 起動画面のASCIIロゴを更新しました。

### v3.1.0 の変更点

- GroqのGPT-OSSモデル向けに `max_completion_tokens` と低推論量を指定し、120Bモデルのstrict JSON Schemaリクエストを回帰テストしました。
- GroqのJSON検証エラーで `failed_generation` が返る場合、原因確認用に先頭160文字を表示します。
- AIボットがテキストを持たないLINEメッセージを判定前にスキップし、`getMentions()` の「Message has no text」例外を防ぎます。
- 起動画面のASCIIロゴに表示するバージョンを3.1.0へ更新しました。

### v3.1.1 の変更点

- 通常の `send` と AI の `send_message` から本文の文字数上限を撤廃しました。
- 起動画面のASCIIロゴに制作者名を表示します。
- 2,500文字を超える本文の送信を回帰テストで検証します。

| バージョン | ソース |
|---|---|
| v3.1.1 | [GitHub v3.1.1](https://github.com/y-redhat/LineCLI/tree/v3.1.1) |
| v3.1.0 | [GitHub v3.1.0](https://github.com/y-redhat/LineCLI/tree/v3.1.0) |
| v3.0.0 | [GitHub v3.0.0](https://github.com/y-redhat/LineCLI/tree/v3.0.0) |
| v2.0.1 | [GitHub v2.0.1](https://github.com/y-redhat/LineCLI/tree/v2.0.1) |
| v2.0.0 | [GitHub v2.0.0](https://github.com/y-redhat/LineCLI/tree/v2.0.0) |
| v1.0.1 | [GitHub v1.0.1](https://github.com/y-redhat/LineCLI/tree/v1.0.1) |
| v1.0.0 | [GitHub v1.0.0](https://github.com/y-redhat/LineCLI/tree/v1.0.0) |

最新版へ戻る場合:

```bash
git switch main
git pull --ff-only origin main
bash setup.sh
```

## 開発・テスト

```bash
npm install
npm test
```

## 現在の制限

- Android の Termux を主な実行環境としており、APK や GUI アプリではありません。iOS 用アプリやデスクトップ向けインストーラーも提供していません。
- LINEJS と LINE 側の API・権限・ログイン仕様に依存します。LINE 側の変更や制限により、ログインや一部の操作が予告なく利用できなくなる場合があります。公式 LINE クライアントではなく、動作やアカウントへの影響は保証されません。
- 認証セッションと受信ログは端末内に保存されます。端末・共有環境の保護は利用者が行ってください。Groq 機能を利用すると、選択した指示や会話情報が Groq に送信されるため、秘密情報を入力しないでください。
- AI の判定・生成結果は常に正しいとは限りません。自動応答や自動化を使う場合は対象と送信内容を確認してください。Groq の API キー、ネットワーク接続、モデルの提供状況や利用制限にも依存します。
- `flow` は専用 DSL の範囲内で動き、JavaScript やシェルを実行できません。ファイルサイズ、ループ、イベント処理、AI 呼び出し、送信数には README 内に記載した上限があります。
- LINE のサーバー側で権限がない操作や、LINEJS が提供していない機能は実行できません。管理操作は取り消せない場合があるため、実行前に対象を確認してください。

## 参考

- [LINEJS ドキュメント](https://linejs.evex.land/)
- [LINEJS GitHub](https://github.com/evex-dev/linejs)

## ライセンス

このプロジェクトは [MIT License](./LICENSE) のもとで公開しています。

## 制作者/謝辞

LineCLI は [y-redhat](https://github.com/y-redhat) が個人で開発しています。LINEJS を開発・保守している Evex チームとコントリビューターの皆さまに感謝します。

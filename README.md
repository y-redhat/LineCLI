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

## 初回ログインと起動

```bash
linecli
```

初回はログイン方法のメニューで `1`（QR）または `2`（メール・パスワード）を明示的に入力してください。空入力ではQRログインへ進まず、エラーを表示して終了します。メニューが操作できない場合は `linecli login --email` を使えます。パスワード入力は画面に表示されず、保存もしません。LINEJSがログイン用の認証情報を `~/.line-cli/linejs-storage.json` に保存します。次回以降は保存済みの認証情報を使って復元を試みます。ローカルの受信ログも `~/.line-cli/` に保存されるため、共有端末ではこのフォルダを他人に見られないようにしてください。

メール・パスワードでログインする場合は、初回起動時または `linecli login` 実行時に `2` を選び、メールアドレスとパスワードを入力します。メニュー入力がうまく動作しない場合は `linecli login --email` を実行すると、選択メニューを介さずメールアドレス入力に進めます。メールアドレスは表示入力、パスワードは非表示入力です。LINEJSが追加のPIN確認を求めた場合は、画面の案内に従ってください。

認証トークン取得後のプロフィール確認 (`getProfile`) がHTTP 404になった場合、警告を表示してプロフィール未確認のままセッションを続行します。この場合、認証トークンが利用可能かは後続のLINE API操作で確認してください。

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
| `listen` | OpenChatの受信を開始 |
| `listen-stop` | 受信を停止 |
| `probe square` | Square関連APIメソッドを表示 |
| `probe chat` | 参加中チャットのAPI情報を表示 |
| `probe message` | 次に受信したメッセージのAPI情報を表示 |
| `purge [チャットMID]` | ローカル保存ログを削除。MID省略時は全件削除 |
| `help` | ヘルプを表示 |
| `exit` | 終了 |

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

`chats`、`chat`、`members`、`send`、`note`、`logs`、`probe`、`listen` は引数付きの単発コマンドとしても実行できます:

```bash
linecli login
linecli chats
linecli chat "チャット名"
linecli members "チャット名" 200
linecli send "チャット名" "こんにちは" 1 300 4
linecli send "チャット名" "こんにちは" 1 300 4 --E
linecli note "チャット名" "お知らせです" --E
linecli logs "チャット名" 50
linecli probe square
linecli listen
```

キック・退出・削除の確認付き操作は、対話プロンプト内で実行してください。

## トラブルシューティング

- **Node.js のバージョンエラー:** `node --version` を確認し、対応版のNode.jsをTermuxからインストールしてください。
- **`linecli: command not found`:** `bash setup.sh` をもう一度実行し、Termuxを再起動するか `export PATH="$PREFIX/bin:$PATH"` を実行してください。
- **依存関係のエラー:** プロジェクトのディレクトリで `npm install` を実行してください。
- **ログイン復元エラー:** 保存トークンが失効している可能性があります。表示された案内に従って再ログインしてください。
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

現在のGitHub版は **v1.0.1** です。各バージョンはGitタグから取得できます。過去版を使う場合は、clone先のディレクトリで次を実行してください:

```bash
git fetch --tags origin
git switch --detach v1.0.0
bash setup.sh
```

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

## 参考

- [LINEJS ドキュメント](https://linejs.evex.land/)
- [LINEJS GitHub](https://github.com/evex-dev/linejs)

## ライセンス

このプロジェクトは [MIT License](./LICENSE) のもとで公開しています。

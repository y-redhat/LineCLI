import { ui } from './ui.js';

export async function promptEmailLogin(auth) {
  const email = (await ui.input('メールアドレス: ')).trim();
  if (!email) throw new Error('メールアドレスが空です');
  let password = await ui.hidden('パスワード（入力内容は表示されません）: ');
  if (!password) throw new Error('パスワードが空です');
  try {
    return await auth.loginFresh({ email, password });
  } finally {
    password = '';
  }
}

export async function promptLogin(auth) {
  ui.out('ログイン方法を選択してください（1 または 2 を入力）:');
  ui.out('  1) QRコード');
  ui.out('  2) メールアドレスとパスワード');
  const method = (await ui.input('選択 [1/2]: ')).trim();
  if (method === '1') return auth.loginFresh();
  if (method === '2') return promptEmailLogin(auth);
  throw new Error('選択を確認できませんでした。1 または 2 を入力してください。メールログインは `linecli login --email` でも開始できます');
}

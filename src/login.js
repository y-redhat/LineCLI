import { ui } from './ui.js';

export async function promptLogin(auth) {
  ui.out('ログイン方法を選択してください:');
  ui.out('  1) QRコード（推奨）');
  ui.out('  2) メールアドレスとパスワード');
  const method = (await ui.input('選択 [1/2、既定: 1]: ')).trim();
  if (!method || method === '1') return auth.loginFresh();
  if (method !== '2') throw new Error('1 または 2 を選択してください');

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

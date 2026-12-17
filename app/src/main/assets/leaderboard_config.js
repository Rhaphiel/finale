/* leaderboard_config.js — YOUNITHM 在线排行榜的连接设置（改这里即可）。
 *
 * apiBase：排行榜服务器地址，必须是 https://（Android 禁止明文 HTTP，iOS 也默认拦截）。
 *          留空 '' = 关闭排行榜：演出准备页不显示排行面板，游戏完全离线照常运行。
 *          例：'https://rank.example.com'；没有域名可以用 'https://141-147-1-2.sslip.io'（把 IP 的点换成横线）。
 * appKey： 与服务器 /opt/rank-finale-leaderboard/.env 里的 LB_APP_KEY 相同（install.sh 结束时会打印）。
 *          它只能挡住随手伪造的请求，拆包的人看得到，所以服务器另外会核对判定数与分数是否对得上。
 * 修改后把 index.html 里的 ?v= 版本号加 1。
 */
window.FINALE_LEADERBOARD = {
  apiBase: '',
  appKey: '',
  song: 'younithm',
  diff: 'aethereal',
};

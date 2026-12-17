# YOUNITHM 排行榜服务器（甲骨文云部署说明）

只用 Python 标准库 + SQLite，不需要 pip。前面挂 Caddy，自动申请并续期 HTTPS 证书。
游戏只走 HTTPS：Android 端已禁止明文 HTTP，iOS 默认也会拦截。

## 1. 准备一个指向服务器的域名

- 有自己的域名：加一条 A 记录指到服务器公网 IP，例如 `rank.example.com`。
- 没有域名：直接用免费的 `公网IP把点换成横线.sslip.io`，例如 IP 是 `141.147.1.2` 就用 `141-147-1-2.sslip.io`，
  它会自动解析到这个 IP，Caddy 一样能拿到正式证书。

## 2. 在甲骨文控制台放行 80 / 443

实例所在子网的 **Security List**（或 Network Security Group）加两条 Ingress 规则：
来源 `0.0.0.0/0`，TCP，目标端口 `80` 和 `443`。（80 用于申请证书，443 是游戏连的端口。）

## 3. 上传并安装

把整个 `server/leaderboard/` 文件夹传到服务器（例如 `scp -r server/leaderboard ubuntu@IP:~/`），然后：

```bash
cd ~/leaderboard
sudo LB_DOMAIN=rank.example.com bash install.sh
```

脚本会：安装 Python 与 Caddy（Ubuntu 用 apt，Oracle Linux 用 dnf）、建立 `/opt/rank-finale-leaderboard/`、
生成随机的 `LB_APP_KEY`、注册 systemd 服务 `rank-finale-leaderboard`、配置 Caddy 反代与 HTTPS、
放行实例本机防火墙的 80/443。最后会打印 **app key**。

检查：

```bash
curl https://rank.example.com/api/v1/health
```

## 4. 填到游戏里

编辑 `app/src/main/assets/leaderboard_config.js`：

```js
apiBase: 'https://rank.example.com',
appKey: '安装脚本最后打印的那串 key',
```

再把 `index.html` 里的 `?v=` 加 1，重新出 APK / IPA。`apiBase` 留空时排行榜面板不显示，游戏照常离线运行。

## 5. 日常维护

```bash
sudo systemctl status rank-finale-leaderboard          # 运行状态
sudo journalctl -u rank-finale-leaderboard -n 100      # 日志
cd /opt/rank-finale-leaderboard
sudo -u rflb python3 leaderboard_server.py --top 20    # 看榜
sudo -u rflb python3 leaderboard_server.py --remove <player_id>   # 删除某个玩家
sudo -u rflb python3 leaderboard_server.py --reset     # 清空全部成绩（例如开服前清掉测试成绩）
```

数据库就是 `/opt/rank-finale-leaderboard/leaderboard.sqlite3`，备份直接复制这个文件（加上同目录的 `-wal` 文件）。

## 规则

- 每个玩家（设备上生成的固定 UUID）每张谱面只保留最高分。
- 排序：`分数降序 → 达成时间升序 → 记录 id 升序`。同分时先达成者在前；再次打出同样的分数不会刷新达成时间。
- 达成时间用 **服务器收到最高分的时间**，玩家改手机时间也抢不到同分排名。离线打出的成绩会先存在手机里，
  下次联网（打开游戏、进演出准备页、打完一局）自动补交。
- AUTO LIVE 的成绩游戏不会上传。
- 服务器会核对：判定数加起来等于谱面总判定数（`LB_ALLOWED_TOTALS`，当前 `younithm_11.mmwz` 是 4494）、
  分数与 PERFECT/GREAT/GOOD 数对得上、签名正确、时间戳在 10 分钟内、同一请求不能重放；
  AP / FC 由判定数推导，不信任客户端。每个 IP 每分钟最多 120 次提交、每个玩家每分钟 6 次。
- **谱面改了总判定数**（加减音符）时，要同步改 `.env` 里的 `LB_ALLOWED_TOTALS` 并重启服务，否则新版客户端的成绩会被拒收。
- 想等活动开始才收成绩：在 `.env` 加 `LB_ACCEPT_FROM=2027-01-15T12:00:00+08:00` 后重启。

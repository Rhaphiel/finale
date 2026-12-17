/* cutscene.js — 「排位群终章」原创过场演出：解禁动画（unlock）与失败动画（failed）
 *
 * - 纯 Canvas 2D 实时绘制 + Web Audio 合成配乐（OfflineAudioContext 预渲染成一条 AudioBuffer），
 *   不解码任何视频，iPad/Android 上不存在 hev1 / moov / MediaCodec 兼容问题。
 * - 每一帧都只由时间 t 决定（固定种子随机数），所以游戏内播放与导出的 MP4 逐帧一致。
 * - credits（制作组名单）的文字、分组与图片在 credits_config.js；配乐在播放时即时合成（不预渲染）。
 * - 对外接口：window.FinaleCutscene = { play, prepare, renderFrame, renderAudio, loadAssets, durations }
 */
(() => {
  'use strict';

  // ====== 可编辑文案与素材（改这里即可，不用动绘制代码） ======
  const CONTENT = {
    days: 500,
    growthLine: '这是，独属于我们的，旅程',
    bossTag: '一切的终章',
    bossTitle: 'YOUNITHM',
    bossArtist: '大国奏音',
    bossDiff: 'AETHEREAL',
    bossLevel: 'X',
    bossCover: 'charts/younithm_cover.png',
    bossAudio: 'charts/younithm.mp3',
    bossPreviewSec: 123.5,
    bossRevealAt: 14.2,
    bossPreviewFadeOutAt: 19.15,
    // 解禁动画「回忆胶片」里飞过的群友语录（取自 题库.txt，只挑了和打歌/排位有关的句子）
    quotes: [
      { line: '不要玩烤了喵，来玩我喵', who: '橘九' },
      { line: '我一天音游时长不少于14小时', who: '996' },
      { line: 'p一串扣起来很舒服', who: '1221' },
      { line: '进群每天都能看b。', who: 'X1Y4n' },
      { line: '发腿有点不太好，可以先发给我审核一下', who: '水瓶' },
      { line: '把你们全侧了', who: '潦夜' },
      { line: '群主不在我就是皇帝', who: '塩' },
      { line: '这都让我 ap 了', who: '无笙' },
      { line: '怎么你们打 37 跟打小歌似的', who: '七海' },
      { line: '等我下班回来看一下', who: '宁宁可爱捏' },
      { line: '我要把你们都c了！！！', who: '曲' },
      { line: '锅锅锅锅锅锅锅锅锅锅锅锅', who: 'Lament' },
    ],
    // 失败动画蓝屏里的「内存转储」彩蛋行
    failDump: [
      { line: '我吓得没手感', who: '996' },
      { line: '我建议你最好把方向摆正', who: '水瓶' },
      { line: '把你们全侧了', who: '潦夜' },
    ],
    // 排位群全体成员（624610786，共 455 位有效成员，去重后 453 个显示名；有群昵称按群昵称，无群昵称按用户名）
    nicknames: [
      "亚铁酱OvO（你群最弱🌸厨）", "ccx(南云绘名）", "梦菀", "冷晴", "沐仙", "chengzi", "池澈", "Холодная луна",
      "💀💀💀💀💀💀💀💀💀", "乳糖酸ちゃん・∇・）～不排位了（？）～", "璨星终落", "雨泣", "ItzRDAqwq", "云朵龙卷风", "［］", "-MUNUM-",
      "凌（肘击高三中）", "玖姚笙", "凌晓璇", "イカ焼き", "无名氏", "Guy bot⑨lowiro ˶╹ꇴ╹˶ ) ～", "冬开开开开开", "玻璃心",
      "罗移", "大猫", "鞍纸包鸡", "春日影高手要乐奈", "MH丨天海春香", "逼罗猫？！", "海露花", "Hans Lüdemann",
      "渝", "轮椅漂移冠军", "チップ", "七酒（排位练歌，大师段不是本人）", "QuiQ", "R", "机器hoo1号", "琉海",
      "肝帝夏雨", "沂磊", "火因土成墨木卯", "三日月踘", "天马司bot五号机", "siηgularity", "小纪神", "WhyTearIN",
      "该怎么描述你呢", "shaaaovo", "木杏", "洋仔和乐乐", "送分bot", "一ノ瀬凌@ccbc 没定级", "雨", "fql",
      "光钻", "日月", "电流", "ickちゃん推し", "阿光", "幸福刑", "🌼困困送分bot♪（钻1守门员）", "吾亦醉汝何",
      "Mayuri", "没有手速", "蔡徐坤的QQ账号", "Ny-Ao", "Lin", "Luachra", "闪闪发光心动不已-尊师The Guru", "一二三四五六七",
      "The Soul of Wind", "蒼月雫", "小赵ouo", "氵木风", "病娇•喵玖澪Mioikurin❤️", "零度2.3.9", "网恋ena被骗1w付费水", "jss",
      "羊", "雪落", "🕛🕕", "梓欣（排到apd自动-1星）", "叶漓", "鹿目圆", "小醚", "鸭鸭(＞ ‸ ＜)",
      "StarsOnEarth_星映天下", "梨", "栞葉るり", "CSCP0000（平板送修中，勇闯手机排位）", "清流柚（最高钻石2，目前白金段送分中）", "已hide", "vv", "pjoxy600（六兆年apd&psi apd诋毁者)",
      "pjoxy600", "X1Y4n", "Catcats", "潦夜（肘击高三中", "反了", "晚晴梦叶@Ccle/Litaa♫/βlαnoir☆", "雨晴るる", "安酱",
      "馄饨馅饺子", "桃夭夭", "雨-rain_（幽法ma爱好者）", "A.n.a.", "彼方云城i🍃", "月湾", "求求了让我ap吧", "前方50米发现咲希的冰冰袜",
      "Amia", "anTiCube", "mnr世一推", "羽屿屿屿", "火坤面", "Hana", "清秋", "想成为怪兽",
      "白鸟", "幽屋少女@711", "88900a", "Kurakuen", "平安是福", "0zhouyq", "Nathan100", "h00",
      "梦野辉夜", "unatt", "阳彡初夏（钻石冲大师求放过）", "现生较忙潜水致歉", "陈水水", "時雨羽衣（新手1）", "Jankey", "卷心菜",
      "M.cy★炎伤", "小白菜往下掉", "L16YE", "1", "张雨欣", "227", "面包｜已开学", "好饿呀，好困呀",
      "ralw", "水母猫", "CaTairitsu520", "Lishu（树里）", "洗猫机（代烤森对话12r-14r/人）", "灰ノ魔女", "#99CCFF", "semtex（纯纯的菜",
      "音游嘛，重在听歌（", "🍁💯（。", "穗恋. ~喵", "hojstyer/16岁的心脏紫谱诋毁者", "ね", "Applebird", "非", "乌野黄毛耳钉男内部爱",
      "雀魂麻将酱", "黄金憨憨（小师", "Star1th（大师1）", "空气", "tsqn", "橋", "空空（军训狂魔版）（mas+apd fc余13）", "光反_GF",
      "几何Nickube", "迷路猫", "我和中二联动和解了...真的", "离岸", "1Daylight1", "可晴", "TearJerker", "Fronsmia·Mapemorn",
      "忧伤马迎秋/Ptlzz（等待复活）", "霞燄旖旎", "world.search (you) ;", "Zephyrs", "block", "300", "小梦", "那由多（国烤排位诋毁者",
      "GT_Terest", "Rika", "a9", "柒旧", "PokyWe／真秘传100+ / APD32-制霸", "绚音夕七", "小小唯", "Wakakaka@Pomelo720",
      "派蒙", "呃", "eveee", "水温探测bot", "锅包肉", "GT_YX沅绪", "Yuki", "KaguraAmou",
      "0FDR0@TLS", "Carrot（高三牲版）", "婭婭", "𝙃𝙞𝙤𝙠", "鸡苗", "唯唯猫", "H12838/老手工作人员（新手1）", "soul",
      "枕梦梦梦梦梦", "积木", "沐七", "葵", "にこ刷刷", "一般路过猫猫", "GREAT 0001", "珈百璃の堕落",
      "陳浩南", "肥屎宝宝", "Lunatica", "！。喿喿。！", "TITXNIX", "『侑』（マスター*たくさん）", "Saker", "skyhigh173",
      "yourenset", "𝕾𝖑𝖊𝖊𝖕", "刃心", "にゃくす@抹茶拿铁", "ra16594的M子(舞大将取得!)", "夜晚韩中（新手）", "ininiSUU-ovo", "Lia＝Fail",
      "Y01na/希望闪若繁星", "うま！", "IMAWANOKIWA", "繁星祈愿", "Taruer", "喵轩", "斗转星移", "虾滑zi-大师",
      "Q劈财", "۶•͈⚇•͈♡", "chcp65001", "于于小哈", "可颂.", "神樂坂 🎀伊茈茜🎀🍥", "提佛喜欢睡觉", "再起不能的失败",
      "望月肥波", "XT", "xwsb", "MSC丶 无笙", "震惊.jpg", "受诱0萨萨几", "雪棉豆沙", "夏野夜椰喵（休眠版）",
      "光翼Ⅰ MST♬轻语", "szk", "白云", "Asakaze （34+fc 14/?)", "木二", "璃梨子", "✿", "Art逸风",
      "煊泠", "NANXI", "ebqaq", "YanG(幽法ma诋毁者)", "Peng", "言浅-_- （小号言深", "Desire", "Yuki喝温白开",
      "mnr", "wlbj233", "wwwwha", "Ethan=^ω^=", "湖湖", "null（新手工作人员）", "橘九/owo（xhs11317369549）", "stoorz",
      "阿光重度依赖", "Q群管家", "宵崎奏", "LxBot", "花凤（大师）", "榨汁机想睡大觉", "菠萝（感冒好麻烦", "Ani",
      "卷卷 玩玩玩玩", "超铀元素", "airi！", "门人之艮（手拇）", "ENdeAring", "𐎼𐎠𐎱𐎹𐎢𐎫𐎠", "saikou", "hhh",
      "8.32", "派PaI", "哦吼吼", "Kocatia", "貓尾草", "Kozorio", "曲喵", "柳林（钻1 练习apd中）",
      "#8888cc", "透群友@Event1de", "振东震动真冬", "星降る夜と一輪の花", "泠韵", "嘿嘿喵", "梦尽天明（有事请私信）", "奶茶鼠",
      "白鹭胡桃", "究极鸽子（新手-1）", "比如某只白鸟", "看看小鸽", "雪猪王", "薯条猫", "綤觌", "恩",
      "山鸠", "Equfix", "angoxhx磨炼中求别踢", "日月光华", "kkkkkket咪（群小透明", "NNNNNNNNN", "白日梦想家", "め",
      "梦色融解", "夜.yc", "kata（送分bot）", "Yorz_73", "焦糖咪多（被腱鞘炎肘击版）", "yyyyyyy", "单身", "Estrella",
      "你是准备吗", "Wu.", "LLawlietKr(大师)", "Psl", "Strrrffe！", "猫和耗儿", "胡萝卜说白了就是白萝卜", "zzz",
      "996", "Nagiha", "两斤糖", "たきれ", "pj枣sk600（六兆年apd诋毁者）（冬枣赞誉者）", "Tvion", "xInheart", "tsugumi",
      "H.Y", "aaa", "凉面夹饼", "拿出手机上台阶", "砂锅鹅（谁都打不过", "M5", "abyss.(语喵版)", "Play Like You Never Did Before.",
      "鹅鹅本鹅", "除草剂", "花里みのり", "花花", "青从", "星港", "沃要打舞萌", "小羊羔",
      "散々な日々🗡️🛡️🔪x27", "Ooooooooo", "贵妃爱跳水", "安熙", "Cans＆flying_罐羽✨", "ASAH1ZEZT", "lrku", "七个字",
      "理勿(底层白金", "qwq", "conflict", "Stormy丶EYE", "18181", "写作悔恨的未来♪", "芝士：扣5打一把舞萌dx", "明日l.y.",
      "晓星", "棗 イロハ", "夕阴阴阴", "黑暗优子!!!!", "樱花雨", "꧁༺༃༒༃༻꧂", "vmv", "全网最区的赤红",
      "apple", "BCC仓鼠", "我是可爱小萌新破滅落", "虹月", "海海的⑦", "猫粮", "愛される妄想.六十一", "星薙 雨",
      "绘名捏捏酱☆铃木羽那", "Event1de", "肥妖婆", "菜菜的小黑白", "请别让这份情感枯竭", "／", "洛离", "静渊OvO",
      "关春日", "无判", "猪妞红包发不停", "BR1GHTNESS", "两不睡菌", "y.@抖音求真", "llb", "桃兔雨詩@萝莉",
      "神代类大魔王", "気蛸咕咕", "葉月", "小狗", "𝓢𝓮𝓵𝓹𝓸𝓷𝓽𝓪", "汐", "回忆终幕表", "蓝某人（送分版）",
      "fffdccJQi", "木亶", "幽幽子", "Salt", "APbot", "可怜BOT", "Yurisaki", "Sakura",
      "尼菲谢BOT", "花嘿嘿", "筱晴.aaa", "MT_Flow_心流", "malveillance", "默默无闻", "miku", "唧",
      "古明地一心", "浅", "不会起名（上学中）", "illusion", "🤗", "MingYuu", "ATRI·Sirius", "苹果派🍎",
      "很社恐不怎么发言", "大潘儿", "贝鳞", "是板鸭酱不是酱板鸭", "這就是我註定的結局嗎。",
    ],
  };

  const DUR = { failed: 8.6, unlock: 19.6, credits: creditsConfig().duration };
  // Audio tails ring past the last frame (the unlock crash decays into the YOUNITHM intro).
  const AUDIO_DUR = { failed: 8.8, unlock: 21.2 };

  const SANS = '"SekaiFont", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", "Noto Sans SC", "Source Han Sans SC", sans-serif';
  const MONO = 'Menlo, "SF Mono", Consolas, "Roboto Mono", "Noto Sans Mono", "DejaVu Sans Mono", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", monospace';
  const SERIF = '"Times New Roman", "Noto Serif", Georgia, "Songti SC", "Noto Serif CJK SC", serif';
  const GLYPHS = '▓▒░█#@$%&?!§¥∆ΩЖЯФΨλΞ0123456789ABCDEF';

  // ====== math ======
  const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const seg = (t, a, b) => clamp((t - a) / (b - a));
  const TAU = Math.PI * 2;
  const E = {
    inQuad: (t) => t * t,
    outQuad: (t) => 1 - (1 - t) * (1 - t),
    inCubic: (t) => t * t * t,
    outCubic: (t) => 1 - Math.pow(1 - t, 3),
    inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
    inOutSine: (t) => -(Math.cos(Math.PI * t) - 1) / 2,
    outExpo: (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t)),
    inExpo: (t) => (t <= 0 ? 0 : Math.pow(2, 10 * t - 10)),
    outBack: (t) => {
      const c1 = 1.70158;
      const c3 = c1 + 1;
      return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
    },
  };
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  // Stateless per-(index, step) noise for flicker / glyph cycling.
  function hash2(a, b) {
    let h = Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  // ====== canvas helpers ======
  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.ceil(w));
    c.height = Math.max(1, Math.ceil(h));
    return c;
  }
  function rrect(g, x, y, w, h, r) {
    const rr = Math.max(0, Math.min(r, w / 2, h / 2));
    g.beginPath();
    g.moveTo(x + rr, y);
    g.lineTo(x + w - rr, y);
    g.arcTo(x + w, y, x + w, y + rr, rr);
    g.lineTo(x + w, y + h - rr);
    g.arcTo(x + w, y + h, x + w - rr, y + h, rr);
    g.lineTo(x + rr, y + h);
    g.arcTo(x, y + h, x, y + h - rr, rr);
    g.lineTo(x, y + rr);
    g.arcTo(x, y, x + rr, y, rr);
    g.closePath();
  }
  // Manual letter-spacing (ctx.letterSpacing is missing on iOS < 17). Centered on x.
  function spacedWidth(g, text, spacing) {
    const chars = Array.from(text);
    let w = 0;
    for (const ch of chars) w += g.measureText(ch).width;
    return w + spacing * Math.max(0, chars.length - 1);
  }
  function spacedText(g, text, x, y, spacing, mode = 'fill') {
    const chars = Array.from(text);
    const total = spacedWidth(g, text, spacing);
    let px = x - total / 2;
    const prevAlign = g.textAlign;
    g.textAlign = 'left';
    for (const ch of chars) {
      if (mode === 'stroke') g.strokeText(ch, px, y);
      else g.fillText(ch, px, y);
      px += g.measureText(ch).width + spacing;
    }
    g.textAlign = prevAlign;
    return total;
  }
  function fitFont(g, text, weight, size, family, maxW) {
    let s = size;
    g.font = `${weight} ${s}px ${family}`;
    const w = g.measureText(text).width;
    if (w > maxW && w > 0) {
      s = Math.max(8, Math.floor(size * (maxW / w)));
      g.font = `${weight} ${s}px ${family}`;
    }
    return s;
  }
  const glowCache = new Map();
  function glowSprite(rgb, size) {
    const key = `${rgb}|${size}`;
    let c = glowCache.get(key);
    if (c) return c;
    c = makeCanvas(size, size);
    const g = c.getContext('2d');
    const gr = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    gr.addColorStop(0, `rgba(${rgb},1)`);
    gr.addColorStop(0.25, `rgba(${rgb},0.55)`);
    gr.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = gr;
    g.fillRect(0, 0, size, size);
    glowCache.set(key, c);
    return c;
  }
  // Pre-rendered glyph atlas: drawImage per cell is far cheaper than fillText for hundreds of cells.
  function buildGlyphAtlas(cell, color, weight = 900) {
    const chars = Array.from(GLYPHS);
    const c = makeCanvas(cell * chars.length, cell);
    const g = c.getContext('2d');
    g.fillStyle = color;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `${weight} ${Math.round(cell * 0.72)}px ${MONO}`;
    chars.forEach((ch, i) => g.fillText(ch, i * cell + cell / 2, cell / 2 + cell * 0.04));
    return { canvas: c, cell, count: chars.length };
  }
  function drawGlyph(g, atlas, idx, x, y, size) {
    const i = ((idx % atlas.count) + atlas.count) % atlas.count;
    g.drawImage(atlas.canvas, i * atlas.cell, 0, atlas.cell, atlas.cell, x, y, size, size);
  }
  function scramble(text, t, resolve, salt) {
    // resolve 0..1: share of characters already locked to the real text.
    const chars = Array.from(text);
    const step = Math.floor(t / 0.06);
    return chars.map((ch, i) => {
      if (ch === ' ') return ' ';
      const locked = hash2(i * 31 + salt, 7) < resolve && hash2(i + salt, step) > 0.18;
      return locked ? ch : GLYPHS[Math.floor(hash2(i * 13 + salt, step) * GLYPHS.length)];
    }).join('');
  }

  // Horizontal tear: copy the frame to scratch, then redraw a few bands shifted sideways.
  function tearFrame(g, scratch, W, H, amount, t, salt, tint) {
    if (amount <= 0.01) return;
    const s = scratch.getContext('2d');
    s.globalCompositeOperation = 'copy';
    s.drawImage(g.canvas, 0, 0);
    s.globalCompositeOperation = 'source-over';
    const step = Math.floor(t / 0.045);
    const bands = 3 + Math.floor(amount * 9);
    for (let i = 0; i < bands; i += 1) {
      const r1 = hash2(i + salt, step);
      const r2 = hash2(i * 7 + salt, step + 3);
      const r3 = hash2(i * 3 + salt, step + 11);
      const y = Math.floor(r1 * H);
      const h = Math.max(2, Math.floor((0.01 + r2 * 0.07) * H * (0.4 + amount)));
      const dx = (r3 - 0.5) * W * 0.16 * amount;
      g.drawImage(scratch, 0, y, W, h, dx, y, W, h);
      if (tint && r2 > 0.55) {
        g.fillStyle = r3 > 0.5 ? `rgba(255, 30, 70, ${0.22 * amount})` : `rgba(60, 230, 255, ${0.18 * amount})`;
        g.fillRect(0, y, W, h);
      }
    }
  }

  // ====== shared assets ======
  const ASSETS = { cover: null, coverPromise: null };
  function loadImage(src) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }
  function loadAssets() {
    if (!ASSETS.coverPromise) {
      ASSETS.coverPromise = loadImage(CONTENT.bossCover).then((img) => {
        ASSETS.cover = img;
        return img;
      });
    }
    const fontWait = (document.fonts && document.fonts.load)
      ? Promise.all([
        document.fonts.load(`900 40px ${SANS}`, '终章DAY500').catch(() => null),
        document.fonts.load(`700 40px ${SANS}`, '群友').catch(() => null),
      ])
      : Promise.resolve();
    return Promise.all([ASSETS.coverPromise, fontWait]).then(() => true);
  }

  // =====================================================================================
  // FAILED（约 8.6s）：系统蓝屏 → 纯白浮雕双开门轰然闭合 → F A I L E D 定格 → 淡入纯黑
  // =====================================================================================
  function drawDoorPanel(w, h, u) {
    // LEFT door: hinge at x=0, meeting seam at x=w. The right door is this canvas mirrored.
    const c = makeCanvas(w, h);
    const g = c.getContext('2d');
    const base = g.createLinearGradient(0, 0, w, 0);
    base.addColorStop(0, '#eceef4');
    base.addColorStop(0.35, '#fbfbfd');
    base.addColorStop(0.8, '#ffffff');
    base.addColorStop(1, '#f2f3f7');
    g.fillStyle = base;
    g.fillRect(0, 0, w, h);
    const vshade = g.createLinearGradient(0, 0, 0, h);
    vshade.addColorStop(0, 'rgba(255,255,255,0.6)');
    vshade.addColorStop(0.5, 'rgba(255,255,255,0)');
    vshade.addColorStop(1, 'rgba(180,186,204,0.18)');
    g.fillStyle = vshade;
    g.fillRect(0, 0, w, h);

    const emboss = (pathFn, lw) => {
      g.lineJoin = 'round';
      g.lineCap = 'round';
      g.lineWidth = lw;
      g.save();
      g.translate(1.8 * u, 1.8 * u);
      g.strokeStyle = 'rgba(112, 120, 146, 0.42)';
      pathFn();
      g.stroke();
      g.restore();
      g.save();
      g.translate(-1.4 * u, -1.4 * u);
      g.strokeStyle = 'rgba(255, 255, 255, 0.95)';
      pathFn();
      g.stroke();
      g.restore();
      g.strokeStyle = '#e3e6ee';
      pathFn();
      g.stroke();
    };
    const rectPath = (x, y, ww, hh) => () => {
      g.beginPath();
      g.rect(x, y, ww, hh);
    };

    const m1 = 30 * u;
    emboss(rectPath(m1, m1, w - m1 * 2 + 18 * u, h - m1 * 2), 7 * u);
    const m2 = 52 * u;
    emboss(rectPath(m2, m2, w - m2 * 2 + 30 * u, h - m2 * 2), 2.4 * u);

    const px0 = 96 * u;
    const px1 = w - 64 * u;
    const pw = px1 - px0;
    const upY0 = 118 * u;
    const upY1 = h * 0.6;
    const loY0 = h * 0.64;
    const loY1 = h - 112 * u;
    for (const [y0, y1] of [[upY0, upY1], [loY0, loY1]]) {
      const inner = g.createLinearGradient(0, y0, 0, y1);
      inner.addColorStop(0, 'rgba(226, 230, 240, 0.55)');
      inner.addColorStop(0.15, 'rgba(255, 255, 255, 0)');
      inner.addColorStop(1, 'rgba(214, 219, 232, 0.35)');
      g.fillStyle = inner;
      g.fillRect(px0, y0, pw, y1 - y0);
      emboss(rectPath(px0, y0, pw, y1 - y0), 5 * u);
      emboss(rectPath(px0 + 20 * u, y0 + 20 * u, pw - 40 * u, y1 - y0 - 40 * u), 2 * u);
      // corner fans
      for (const [cxx, cyy, a0] of [[px0 + 20 * u, y0 + 20 * u, 0], [px1 - 20 * u, y0 + 20 * u, Math.PI / 2], [px1 - 20 * u, y1 - 20 * u, Math.PI], [px0 + 20 * u, y1 - 20 * u, Math.PI * 1.5]]) {
        for (let k = 1; k <= 3; k += 1) {
          emboss(() => {
            g.beginPath();
            g.arc(cxx, cyy, k * 13 * u, a0, a0 + Math.PI / 2);
          }, 1.6 * u);
        }
      }
    }

    // ---- ornament, laid out in panel-relative units so it always stays inside the moldings ----
    const leaf = (x, y, len, ang, wid) => () => {
      g.beginPath();
      const tx = x + Math.cos(ang) * len;
      const ty = y + Math.sin(ang) * len;
      const nx = -Math.sin(ang) * wid;
      const ny = Math.cos(ang) * wid;
      g.moveTo(x, y);
      g.quadraticCurveTo((x + tx) / 2 + nx, (y + ty) / 2 + ny, tx, ty);
      g.quadraticCurveTo((x + tx) / 2 - nx, (y + ty) / 2 - ny, x, y);
    };
    const curl = (x, y, r0, turns, dir, a0) => () => {
      g.beginPath();
      const n = 48;
      for (let i = 0; i <= n; i += 1) {
        const p = i / n;
        const a = a0 + dir * p * turns * TAU;
        const r = r0 * (1 - 0.78 * p);
        const xx = x + Math.cos(a) * r;
        const yy = y + Math.sin(a) * r;
        if (i === 0) g.moveTo(xx, yy);
        else g.lineTo(xx, yy);
      }
    };
    const rosette = (x, y, r, petals) => {
      for (let k = 0; k < petals; k += 1) emboss(leaf(x, y, r, (k / petals) * TAU - Math.PI / 2, r * 0.24), 1.4 * u);
      emboss(() => {
        g.beginPath();
        g.arc(x, y, r * 0.22, 0, TAU);
      }, 1.6 * u);
    };
    // upper panel: segmental-arch inner molding
    const ix0 = px0 + 44 * u;
    const ix1 = px1 - 44 * u;
    const iy0 = upY0 + 44 * u;
    const iy1 = upY1 - 44 * u;
    const iw = ix1 - ix0;
    const ih = iy1 - iy0;
    const rise = Math.min(ih * 0.16, 70 * u);
    emboss(() => {
      g.beginPath();
      g.moveTo(ix0, iy1);
      g.lineTo(ix0, iy0 + rise);
      g.quadraticCurveTo(ix0 + iw / 2, iy0 - rise, ix1, iy0 + rise);
      g.lineTo(ix1, iy1);
      g.closePath();
    }, 2.2 * u);
    const ocx = ix0 + iw / 2;
    const ocy = iy0 + rise + (ih - rise) * 0.4;
    const k = Math.min(iw, ih - rise) * 0.9;
    // oval medallion + rosette
    emboss(() => {
      g.beginPath();
      g.ellipse(ocx, ocy, k * 0.17, k * 0.25, 0, 0, TAU);
    }, 2.6 * u);
    emboss(() => {
      g.beginPath();
      g.ellipse(ocx, ocy, k * 0.135, k * 0.21, 0, 0, TAU);
    }, 1.4 * u);
    rosette(ocx, ocy, k * 0.1, 12);
    // acanthus sprays + curls on both sides of the medallion
    for (const dir of [-1, 1]) {
      const bx = ocx + dir * k * 0.18;
      for (let j = 0; j < 4; j += 1) {
        const ang = (dir > 0 ? 0 : Math.PI) + dir * (-0.75 + j * 0.5);
        emboss(leaf(bx, ocy, k * (0.2 - j * 0.018), ang, k * 0.035), 1.5 * u);
      }
      emboss(curl(ocx + dir * k * 0.42, ocy - k * 0.12, k * 0.075, 1.15, dir, Math.PI), 1.8 * u);
      emboss(curl(ocx + dir * k * 0.42, ocy + k * 0.12, k * 0.075, 1.15, -dir, Math.PI), 1.8 * u);
      emboss(() => {
        g.beginPath();
        g.moveTo(bx, ocy);
        g.quadraticCurveTo(ocx + dir * k * 0.33, ocy - k * 0.2, ocx + dir * k * 0.42, ocy - k * 0.195);
        g.moveTo(bx, ocy);
        g.quadraticCurveTo(ocx + dir * k * 0.33, ocy + k * 0.2, ocx + dir * k * 0.42, ocy + k * 0.195);
      }, 1.6 * u);
    }
    // crest under the arch
    for (let j = -2; j <= 2; j += 1) emboss(leaf(ocx, iy0 + rise * 0.35 + 46 * u, k * 0.09, -Math.PI / 2 + j * 0.36, k * 0.02), 1.3 * u);
    // lower panel: lozenge with rosette
    const lcx = px0 + pw / 2;
    const lcy = (loY0 + loY1) / 2;
    const lw = pw * 0.28;
    const lh = (loY1 - loY0) * 0.3;
    emboss(() => {
      g.beginPath();
      g.moveTo(lcx, lcy - lh);
      g.lineTo(lcx + lw, lcy);
      g.lineTo(lcx, lcy + lh);
      g.lineTo(lcx - lw, lcy);
      g.closePath();
    }, 2.2 * u);
    rosette(lcx, lcy, Math.min(lw, lh) * 0.5, 8);
    for (const [ax, ay, an] of [[lcx + lw, lcy, 0], [lcx - lw, lcy, Math.PI]]) {
      emboss(leaf(ax, ay, lw * 0.22, an - 0.35, lw * 0.05), 1.3 * u);
      emboss(leaf(ax, ay, lw * 0.22, an + 0.35, lw * 0.05), 1.3 * u);
    }
    // seam shadow + hinge shade
    const seam = g.createLinearGradient(w - 14 * u, 0, w, 0);
    seam.addColorStop(0, 'rgba(160, 168, 190, 0)');
    seam.addColorStop(1, 'rgba(120, 128, 152, 0.55)');
    g.fillStyle = seam;
    g.fillRect(w - 14 * u, 0, 14 * u, h);
    const hinge = g.createLinearGradient(0, 0, 20 * u, 0);
    hinge.addColorStop(0, 'rgba(150, 156, 178, 0.45)');
    hinge.addColorStop(1, 'rgba(150, 156, 178, 0)');
    g.fillStyle = hinge;
    g.fillRect(0, 0, 20 * u, h);
    // handle
    const hx = w - 46 * u;
    const hy = h * 0.62;
    emboss(() => {
      g.beginPath();
      g.moveTo(hx, hy - 70 * u);
      g.lineTo(hx, hy + 70 * u);
    }, 9 * u);
    return c;
  }

  function buildFailedTitle(W, H, u) {
    const fs = Math.round(150 * u);
    const pad = Math.round(60 * u);
    const probe = makeCanvas(4, 4).getContext('2d');
    probe.font = `400 ${fs}px ${SERIF}`;
    const spacing = fs * 0.62;
    const tw = spacedWidth(probe, 'FAILED', spacing);
    const c = makeCanvas(tw + pad * 2, fs * 1.6 + pad * 2);
    const g = c.getContext('2d');
    g.font = `400 ${fs}px ${SERIF}`;
    g.textBaseline = 'middle';
    const midY = c.height / 2;
    // soft drop shadow for the "carved into the door" feel
    g.fillStyle = 'rgba(90, 100, 150, 0.16)';
    spacedText(g, 'FAILED', c.width / 2 + 3 * u, midY + 5 * u, spacing);
    const gr = g.createLinearGradient(0, midY - fs * 0.5, 0, midY + fs * 0.5);
    gr.addColorStop(0, '#c4f6ff');
    gr.addColorStop(0.38, '#7fd2f2');
    gr.addColorStop(0.52, '#6b8fe0');
    gr.addColorStop(1, '#3a2f8f');
    g.fillStyle = gr;
    spacedText(g, 'FAILED', c.width / 2, midY, spacing);
    // thin ice highlight on the upper half
    g.save();
    g.globalCompositeOperation = 'source-atop';
    const hl = g.createLinearGradient(0, midY - fs * 0.5, 0, midY);
    hl.addColorStop(0, 'rgba(255,255,255,0.55)');
    hl.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = hl;
    g.fillRect(0, 0, c.width, midY);
    g.restore();
    return c;
  }

  function createFailedScene(W, H, opts) {
    const u = Math.min(W / 1920, H / 1080);
    const cx = W / 2;
    const cy = H / 2;
    const name = Array.from(String(opts.playerName || '「排位群」的群友')).slice(0, 12).join('');
    const scratch = makeCanvas(W, H);
    const doorW = Math.ceil(W / 2) + 2;
    let doorCanvas = null;
    let titleCanvas = null;
    const d = CONTENT.failDump;
    const lines = [
      [0.06, 'A problem has been detected and YOUNITHM.exe has been shut down'],
      [0.06, 'to prevent damage to your world.'],
      [0.14, ''],
      [0.16, 'SEKAI_500DAYS_LIFE_EXHAUSTED'],
      [0.22, ''],
      [0.26, "If this is the first time you've seen this Stop error screen,"],
      [0.30, 'restart this song. If this screen appears again, follow these steps:'],
      [0.36, ''],
      [0.40, 'Check to make sure your hands are warmed up. If this is a new'],
      [0.44, 'ranked season, ask the group for any 手癖 patches you might need.'],
      [0.50, ''],
      [0.54, 'If problems continue, disable any 连车断电 or 炸车 drivers and stay'],
      [0.58, 'above the 掉档线 before you retry the live.'],
      [0.64, ''],
      [0.68, 'Technical information:'],
      [0.72, ''],
      [0.76, '*** STOP: 0x20270115 (0x000001F4, 0x000007D0, 0x00000000, 0x00000000)'],
      [0.84, ''],
      [0.88, '***  pwq_finale.sys - Address 0500DA75 base at 01150000, DateStamp 20270115'],
      [0.96, ''],
      [1.00, 'Beginning dump of physical memory'],
      [1.08, `  > 「${d[0].line}」  -- ${d[0].who}`],
      [1.16, `  > 「${d[1].line}」  -- ${d[1].who}`],
      [1.24, `  > 「${d[2].line}」  -- ${d[2].who}`],
      [1.34, `Physical memory dump complete.   PLAYER: ${name}   LIFE: 0 / 2000`],
      [1.44, 'This message ends in '],
    ];
    const scan = makeCanvas(4, Math.max(2, Math.round(4 * u)));
    {
      const g = scan.getContext('2d');
      g.fillStyle = 'rgba(0, 0, 20, 0.16)';
      g.fillRect(0, 0, 4, Math.max(1, Math.round(1.4 * u)));
    }
    const R = rng(20270115);
    const dust = Array.from({ length: 46 }, () => ({
      y: R(),
      dir: R() > 0.5 ? 1 : -1,
      sp: 120 + R() * 520,
      up: (R() - 0.5) * 160,
      size: 2 + R() * 5,
      life: 0.5 + R() * 0.6,
    }));
    const T_DOOR0 = 2.25;
    const T_SLAM = 2.55;

    function countdownAt(t) {
      if (t < 1.5) return 3;
      if (t < 1.75) return 2;
      if (t < 2.0) return 1;
      return 0;
    }

    function drawBsod(g, t) {
      const bg = g.createRadialGradient(cx, cy, 0, cx, cy, Math.hypot(W, H) * 0.6);
      bg.addColorStop(0, '#1530b8');
      bg.addColorStop(1, '#07137a');
      g.fillStyle = bg;
      g.fillRect(0, 0, W, H);

      const fs = 22.5 * u;
      const lh = 33 * u;
      const x0 = cx - 860 * u;
      const y0 = cy - 470 * u;
      g.textBaseline = 'top';
      g.textAlign = 'left';
      g.font = `600 ${fs}px ${MONO}`;
      g.fillStyle = '#eef2ff';
      let lastY = y0;
      let lastX = x0;
      for (let i = 0; i < lines.length; i += 1) {
        const [ti, s] = lines[i];
        if (t < ti) break;
        const chars = Array.from(s);
        const p = clamp((t - ti) / 0.07);
        let shown = chars.slice(0, Math.ceil(chars.length * p)).join('');
        if (i === lines.length - 1) shown += String(countdownAt(t));
        g.fillText(shown, x0, y0 + i * lh);
        lastY = y0 + i * lh;
        lastX = x0 + g.measureText(shown).width;
      }
      if (Math.floor(t / 0.18) % 2 === 0) {
        g.fillRect(lastX + 4 * u, lastY + fs * 0.82, fs * 0.6, 3 * u);
      }

      // LIFE badge: drains to zero, then blinks red
      const ba = E.outBack(seg(t, 0.3, 0.6));
      if (ba > 0) {
        const bx = cx + 610 * u;
        const by = cy - 40 * u;
        const r = 132 * u * ba;
        const life = Math.round(2000 * Math.pow(1 - seg(t, 0.55, 1.45), 1.6));
        const dead = life <= 0;
        const blink = dead && Math.floor(t / 0.12) % 2 === 0;
        g.save();
        g.translate(bx, by);
        g.rotate(Math.sin(t * 1.4) * 0.03);
        g.beginPath();
        for (let k = 0; k < 6; k += 1) {
          const a = (k / 6) * TAU + Math.PI / 6;
          const xx = Math.cos(a) * r;
          const yy = Math.sin(a) * r;
          if (k === 0) g.moveTo(xx, yy);
          else g.lineTo(xx, yy);
        }
        g.closePath();
        g.fillStyle = blink ? 'rgba(170, 12, 44, 0.92)' : 'rgba(6, 14, 90, 0.88)';
        g.fill();
        g.lineWidth = 7 * u;
        g.strokeStyle = blink ? '#ff5a78' : '#c9f3ff';
        g.stroke();
        g.lineWidth = 2 * u;
        g.strokeStyle = 'rgba(201, 243, 255, 0.5)';
        g.beginPath();
        g.arc(0, 0, r * 0.74, 0, TAU);
        g.stroke();
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillStyle = '#ffffff';
        g.font = `700 ${26 * u * ba}px ${MONO}`;
        g.fillText('LIFE', 0, -46 * u * ba);
        g.font = `800 ${78 * u * ba}px ${MONO}`;
        g.fillStyle = dead ? '#ffd6de' : '#ffffff';
        g.fillText(String(life), 0, 16 * u * ba);
        g.restore();
      }

      // scanlines
      const pat = g.createPattern(scan, 'repeat');
      if (pat) {
        g.fillStyle = pat;
        g.fillRect(0, 0, W, H);
      }
    }

    function draw(g, t) {
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'source-over';
      if (!doorCanvas) doorCanvas = drawDoorPanel(doorW, H, u);
      if (!titleCanvas) titleCanvas = buildFailedTitle(W, H, u);

      const ts = t - T_SLAM;
      let sx = 0;
      let sy = 0;
      if (ts > 0 && ts < 0.8) {
        const k = Math.exp(-ts * 7.5);
        sx = Math.sin(ts * 92) * 18 * u * k;
        sy = Math.cos(ts * 71) * 12 * u * k;
      }

      if (t < 3.0) {
        drawBsod(g, t);
        // crash glitch at the hard cut, sparse hiccups, then rising tension toward the door
        let gl = Math.max(0, 1 - t / 0.16);
        if (t > 0.5 && t < 1.9 && hash2(7, Math.floor(t / 0.11)) > 0.86) gl = Math.max(gl, 0.35);
        gl = Math.max(gl, seg(t, 1.95, 2.3) * 0.8);
        if (t < T_SLAM) tearFrame(g, scratch, W, H, gl, t, 11, true);
        if (t < 0.1) {
          g.fillStyle = `rgba(255,255,255,${0.7 * (1 - t / 0.1)})`;
          g.fillRect(0, 0, W, H);
        }
      }

      if (t >= T_DOOR0) {
        let close = E.inCubic(seg(t, T_DOOR0, T_SLAM));
        if (ts > 0) close = 1 - (16 * u / (W / 2)) * Math.abs(Math.sin(ts * 24)) * Math.exp(-ts * 11);
        const zoom = 1 + 0.025 * E.inOutSine(seg(t, 3.4, 7.4));
        g.save();
        g.translate(cx + sx, cy + sy);
        g.scale(zoom, zoom);
        g.translate(-cx, -cy);
        const lx = -doorW + doorW * close;
        g.drawImage(doorCanvas, lx, 0);
        g.save();
        g.translate(W - doorW * close + doorW, 0);
        g.scale(-1, 1);
        g.drawImage(doorCanvas, 0, 0);
        g.restore();
        // approaching shadow cast on the BSOD
        if (ts < 0) {
          g.fillStyle = `rgba(0,0,30,${0.35 * close})`;
          g.fillRect(lx + doorW, 0, Math.max(0, W - 2 * doorW * close), H);
        }

        // FAILED: ripple-in, then hold
        if (t >= 3.4) {
          const p = seg(t, 3.4, 4.35);
          const alpha = E.outCubic(p);
          const amp = (1 - E.outCubic(seg(t, 3.4, 4.6))) * 26 * u;
          const tw = titleCanvas.width;
          const th = titleCanvas.height;
          const ox = cx - tw / 2;
          const oy = cy - th / 2 - 6 * u;
          // soft white plate so the lettering separates from the door relief behind it
          g.globalAlpha = alpha * 0.9;
          g.drawImage(glowSprite('255, 255, 255', 256), cx - tw * 0.62, cy - 230 * u, tw * 1.24, 460 * u);
          g.globalAlpha = alpha;
          if (amp > 0.3) {
            const strip = Math.max(2, Math.round(4 * u));
            for (let y = 0; y < th; y += strip) {
              const dx = Math.sin(y * 0.045 / u + t * 9) * amp;
              g.drawImage(titleCanvas, 0, y, tw, strip, ox + dx, oy + y, tw, strip);
            }
          } else {
            g.drawImage(titleCanvas, ox, oy);
          }
          // rules above/below
          const lineW = 560 * u * E.outCubic(seg(t, 3.9, 4.8));
          g.fillStyle = 'rgba(110, 140, 210, 0.55)';
          g.fillRect(cx - lineW / 2, cy - 132 * u, lineW, 2 * u);
          g.fillRect(cx - lineW / 2, cy + 120 * u, lineW, 2 * u);
          g.globalAlpha = 1;
        }

        // light sweep across the closed doors
        const sw = seg(t, 2.95, 4.1);
        if (sw > 0 && sw < 1) {
          const x = lerp(-W * 0.3, W * 1.3, E.inOutSine(sw));
          const gr = g.createLinearGradient(x - 220 * u, 0, x + 220 * u, 0);
          gr.addColorStop(0, 'rgba(255,255,255,0)');
          gr.addColorStop(0.5, 'rgba(255,255,255,0.32)');
          gr.addColorStop(1, 'rgba(255,255,255,0)');
          g.save();
          g.globalCompositeOperation = 'lighter';
          g.fillStyle = gr;
          g.transform(1, 0, -0.35, 1, 0, 0);
          g.fillRect(x - 220 * u - H * 0.35, 0, 440 * u + H * 0.7, H);
          g.restore();
        }
        g.restore();

        // slam dust + flash
        if (ts > 0 && ts < 1.3) {
          for (const p of dust) {
            const lt = ts / p.life;
            if (lt >= 1) continue;
            const x = cx + p.dir * p.sp * u * E.outCubic(lt) * 0.9;
            const y = p.y * H + p.up * u * lt;
            g.globalAlpha = (1 - lt) * 0.6;
            g.fillStyle = '#c8ccd8';
            g.fillRect(x, y, p.size * u, p.size * u);
          }
          g.globalAlpha = 1;
          g.fillStyle = `rgba(255,255,255,${0.75 * Math.exp(-ts * 9)})`;
          g.fillRect(0, 0, W, H);
        }
      }

      // fade to pure black
      const fb = E.inOutSine(seg(t, 7.0, 8.2));
      if (fb > 0) {
        g.fillStyle = `rgba(0,0,0,${fb})`;
        g.fillRect(0, 0, W, H);
      }
    }

    return { duration: DUR.failed, draw };
  }

  // =====================================================================================
  // UNLOCK（约 19.6s）：封印的谱面卡 → 真白なセカイ · DAY 1→500 · 群友星河 → 回忆胶片穿梭
  //                    → 信号撕裂 · 红黑乱码侵蚀 · 倒数 → 白色世界碎裂 → 一切的终章 YOUNITHM → 白闪
  // Heartbeat of the unlock cutscene, shared by the picture and the score so every pulse lands on a beat.
  // It never stops and keeps tightening toward the reveal: 0.9 s apart in the sealed card, 0.36 s at the end.
  const UNLOCK_SILENCE = [13.92, 14.18]; // hold-your-breath gap right before the shatter
  function unlockHeartbeats() {
    const out = [];
    const spans = [
      [0.72, 2.3, 0.88, 0.88, 0.6],
      [2.6, 6.8, 1.0, 0.82, 0.3],
      [6.9, 10.5, 0.78, 0.55, 0.48],
      [10.7, 13.9, 0.52, 0.34, 0.75],
    ];
    for (const [a, b, p0, p1, gain] of spans) {
      let t = a;
      while (t < b) {
        out.push({ t, g: gain, main: true });
        out.push({ t: t + 0.19, g: gain * 0.62, main: false });
        t += lerp(p0, p1, (t - a) / (b - a));
      }
    }
    return out.sort((x, y) => x.t - y.t);
  }

  // =====================================================================================
  function createUnlockScene(W, H, opts) {
    const u = Math.min(W / 1920, H / 1080);
    const cx = W / 2;
    const cy = H / 2;
    const player = Array.from(String(opts.playerName || '「排位群」的群友')).slice(0, 12).join('');
    const scratch = makeCanvas(W, H);
    const R = rng(500);
    const PASTEL = ['103, 240, 214', '255, 143, 208', '185, 166, 255', '143, 216, 255', '255, 214, 120'];

    // --- nickname "stars": 3-layer depth-field galaxy so all ~455 members shine cleanly ---
    const STAR_LAYERS = [
      { weight: 600, size: 13.5, maxW: 132, alpha: 0.34, glow: 16, glowDy: 11, color: 'rgba(116, 128, 166, 1)', wobScale: 0.42 },
      { weight: 700, size: 17.5, maxW: 170, alpha: 0.56, glow: 26, glowDy: 17, color: 'rgba(94, 106, 146, 1)', wobScale: 0.70 },
      { weight: 700, size: 23, maxW: 232, alpha: 0.95, glow: 42, glowDy: 26, color: 'rgba(66, 76, 114, 1)', wobScale: 1.0 },
      { weight: 900, size: 34, maxW: 360, alpha: 1.00, glow: 96, glowDy: 40, color: '#1fbfa1', wobScale: 1.0 },
    ];
    const names = CONTENT.nicknames.slice();
    for (let i = names.length - 1; i > 0; i -= 1) {
      const j = Math.floor(R() * (i + 1));
      [names[i], names[j]] = [names[j], names[i]];
    }
    const estW = (text, size) => Array.from(text).reduce((w, ch) => w + (/[\u2E80-\uFFEF]/.test(ch) ? 1.04 : 0.72), 0) * size;

    const totalN = names.length;
    const nearTarget = Math.min(78, Math.max(13, Math.round(totalN * 0.17)));
    const midTarget = Math.min(150, Math.round(Math.max(0, totalN - nearTarget) * 0.40));
    const farTarget = Math.max(0, totalN - nearTarget - midTarget);

    // Assign depth layer per chronological arrival order:
    // First 13 founding members sit on Layer 2 (Near); remaining members interleave across all 3 layers.
    const layerOfOrder = new Array(totalN);
    let nearLeft = Math.max(0, nearTarget - Math.min(13, totalN));
    let midLeft = midTarget;
    let farLeft = farTarget;
    for (let i = 0; i < totalN; i += 1) {
      if (i < 13) {
        layerOfOrder[i] = 2;
      } else {
        const rem = farLeft + midLeft + nearLeft;
        const pick = R() * rem;
        if (pick < farLeft) {
          layerOfOrder[i] = 0;
          farLeft -= 1;
        } else if (pick < farLeft + midLeft) {
          layerOfOrder[i] = 1;
          midLeft -= 1;
        } else {
          layerOfOrder[i] = 2;
          nearLeft -= 1;
        }
      }
    }

    // 1) Place Layer 2 (Near focal stars) + Player first with fast pairwise repulsion (~80 items, < 2ms).
    const nearStars = [];
    let nearIdx = 0;
    for (let i = 0; i < totalN; i += 1) {
      if (layerOfOrder[i] !== 2) continue;
      const nm = names[i];
      const spec = STAR_LAYERS[2];
      const a = nearIdx * 2.39996 + R() * 0.45;
      nearIdx += 1;
      const rx = lerp(430, 895, Math.sqrt(R()));
      const ry = lerp(250, 470, Math.sqrt(R()));
      nearStars.push({
        name: nm,
        layer: 2,
        bx: Math.cos(a) * rx,
        by: Math.sin(a) * ry,
        w: Math.min(estW(nm, spec.size), spec.maxW) + 22,
        h: spec.size + 32,
        wob: (7 + R() * 8) * spec.wobScale,
        ph: R() * TAU,
        col: PASTEL[i % PASTEL.length],
        size: spec.size,
        maxW: spec.maxW,
        order: i,
      });
    }
    const meStar = {
      name: player,
      layer: 3,
      bx: 520,
      by: 300,
      w: Math.min(estW(player, 34), 360) + 24,
      h: 64,
      wob: 6,
      ph: 1,
      col: '103, 240, 214',
      size: 34,
      maxW: 360,
      order: -1,
      me: true,
    };
    nearStars.push(meStar);

    for (let iter = 0; iter < 65; iter += 1) {
      for (let i = 0; i < nearStars.length; i += 1) {
        const p = nearStars[i];
        for (let j = i + 1; j < nearStars.length; j += 1) {
          const q = nearStars[j];
          const dx = q.bx - p.bx;
          const dy = q.by - p.by;
          const ox = (p.w + q.w) / 2 + 16 - Math.abs(dx);
          const oy = (p.h + q.h) / 2 + 12 - Math.abs(dy);
          if (ox <= 0 || oy <= 0) continue;
          const wp = p.me ? 0 : q.me ? 1 : 0.5;
          const wq = 1 - wp;
          if (oy < ox) {
            const sgn = dy >= 0 ? 1 : -1;
            p.by -= sgn * oy * wp * 0.65;
            q.by += sgn * oy * wq * 0.65;
          } else {
            const sgn = dx >= 0 ? 1 : -1;
            p.bx -= sgn * ox * wp * 0.65;
            q.bx += sgn * ox * wq * 0.65;
          }
        }
      }
      for (const p of nearStars) {
        if (p.me) continue;
        if (Math.abs(p.bx) < 418 + p.w / 2 && p.by > -262 - p.h / 2 && p.by < 236 + p.h / 2) {
          const toTop = p.by + 262 + p.h / 2;
          const toBottom = 236 + p.h / 2 - p.by;
          const toSide = 418 + p.w / 2 - Math.abs(p.bx);
          const m = Math.min(toTop, toBottom, toSide);
          if (m === toSide) p.bx += (p.bx >= 0 ? 1 : -1) * toSide;
          else if (m === toTop) p.by -= toTop;
          else p.by += toBottom;
        }
        p.bx = clamp(p.bx, -935 + p.w / 2, 935 - p.w / 2);
        p.by = clamp(p.by, -505 + p.h / 2, 512 - p.h / 2);
      }
    }

    // 2) Build staggered hex-grid slots for Mid (layer 1) & Far (layer 0), preferring gaps between Near stars.
    function buildLatticeSlots(pitchX, pitchY, offX, offY, padX, padY, clearW, clearTop, clearBot, avoidList, avoidY) {
      const slots = [];
      const xMin = -945 + padX;
      const xMax = 945 - padX;
      const yMin = -518 + padY;
      const yMax = 518 - padY;
      let rowIdx = 0;
      for (let y = yMin + offY; y <= yMax; y += pitchY, rowIdx += 1) {
        const stagger = (rowIdx % 2) * (pitchX * 0.5);
        for (let x = xMin + offX + stagger; x <= xMax; x += pitchX) {
          const bx = clamp(x + (R() - 0.5) * pitchX * 0.30, xMin, xMax);
          const by = clamp(y + (R() - 0.5) * pitchY * 0.32, yMin, yMax);
          if (Math.abs(bx) < clearW && by > clearTop && by < clearBot) continue;
          if (Math.abs(bx - 520) < 170 && Math.abs(by - 300) < 56) continue;
          let minClear = 999;
          for (let k = 0; k < avoidList.length; k += 1) {
            const a = avoidList[k];
            const dx = Math.max(0, Math.abs(bx - a.bx) - (a.w * 0.5 + 32));
            const dy = Math.max(0, Math.abs(by - a.by) - avoidY);
            const d = dx + dy * 2.4;
            if (d < minClear) minClear = d;
          }
          slots.push({ bx, by, score: minClear + R() * 14 });
        }
      }
      // Prefer open gaps with high clearance from focal Near stars, then shuffle the top chosen pool
      slots.sort((a, b) => b.score - a.score);
      return slots;
    }

    const midPool = buildLatticeSlots(162, 38, 64, 14, 86, 26, 420, -258, 238, nearStars, 26);
    const midSlots = midPool.slice(0, Math.max(midTarget, 1));
    for (let i = midSlots.length - 1; i > 0; i -= 1) {
      const j = Math.floor(R() * (i + 1));
      [midSlots[i], midSlots[j]] = [midSlots[j], midSlots[i]];
    }

    const farPool = buildLatticeSlots(134, 32, 0, 0, 70, 20, 412, -252, 232, nearStars, 20);
    const farSlots = farPool.slice(0, Math.max(farTarget, 1));
    for (let i = farSlots.length - 1; i > 0; i -= 1) {
      const j = Math.floor(R() * (i + 1));
      [farSlots[i], farSlots[j]] = [farSlots[j], farSlots[i]];
    }

    let farIdx = 0;
    let midIdx = 0;
    const farStars = [];
    const midStars = [];

    for (let i = 0; i < totalN; i += 1) {
      const layer = layerOfOrder[i];
      if (layer === 2) continue;
      const nm = names[i];
      const spec = STAR_LAYERS[layer];
      const col = PASTEL[i % PASTEL.length];
      const ph = R() * TAU;
      if (layer === 0) {
        const sl = farSlots[farIdx % farSlots.length] || { bx: (R() - 0.5) * 1700, by: (R() - 0.5) * 940 };
        const wrap = farIdx >= farSlots.length ? 1 : 0;
        farIdx += 1;
        farStars.push({
          name: nm,
          layer: 0,
          bx: sl.bx + (wrap ? (R() - 0.5) * 44 : 0),
          by: sl.by + (wrap ? (R() - 0.5) * 18 : 0),
          wob: (4 + R() * 6) * spec.wobScale,
          ph,
          col,
          size: spec.size,
          maxW: spec.maxW,
          order: i,
        });
      } else {
        const sl = midSlots[midIdx % midSlots.length] || { bx: (R() - 0.5) * 1650, by: (R() - 0.5) * 900 };
        const wrap = midIdx >= midSlots.length ? 1 : 0;
        midIdx += 1;
        midStars.push({
          name: nm,
          layer: 1,
          bx: sl.bx + (wrap ? (R() - 0.5) * 52 : 0),
          by: sl.by + (wrap ? (R() - 0.5) * 22 : 0),
          wob: (6 + R() * 8) * spec.wobScale,
          ph,
          col,
          size: spec.size,
          maxW: spec.maxW,
          order: i,
        });
      }
    }

    // Pre-sorted back-to-front by layer (0 -> 1 -> 2 -> 3) so draw calls only switch g.font 4 times per frame.
    const stars = [...farStars, ...midStars, ...nearStars];
    const starFadeSpan = Math.max(3, Math.round(totalN * 0.03));

    // --- warp streaks ---
    const streaks = Array.from({ length: 220 }, (_, i) => ({
      a: R() * TAU,
      z0: R(),
      col: PASTEL[i % PASTEL.length],
      w: 1.5 + R() * 3.5,
      off: 0.15 + R() * 0.85,
    }));

    // --- memory film: chat bubbles flying out of the vanishing point ---
    const bubbles = CONTENT.quotes.map((q, i) => {
      const side = i % 4;
      const ang = [-2.55, -0.55, 2.6, 0.6][side] + (R() - 0.5) * 0.5;
      return { ...q, t0: 6.9 + i * 0.3, ang, col: PASTEL[(i * 2) % PASTEL.length], seed: R() };
    });

    // --- shard mesh (crack lines are the shard edges, so the shatter tears along them) ---
    const RINGS = [0, 120, 260, 430, 640, 880, 1170, 1560];
    const NA = 18;
    const verts = RINGS.map((r, k) => Array.from({ length: NA }, (_, j) => {
      if (k === 0) return { x: 0, y: 0 };
      const a = (j / NA) * TAU + (R() - 0.5) * (TAU / NA) * 0.7 + k * 0.21;
      const rr = r * (1 + (R() - 0.5) * 0.22);
      return { x: Math.cos(a) * rr * u, y: Math.sin(a) * rr * u * 0.92 };
    }));
    const shards = [];
    for (let k = 0; k < RINGS.length - 1; k += 1) {
      for (let j = 0; j < NA; j += 1) {
        const j2 = (j + 1) % NA;
        const quad = k === 0
          ? [verts[0][0], verts[1][j], verts[1][j2]]
          : [verts[k][j], verts[k][j2], verts[k + 1][j2], verts[k + 1][j]];
        const polys = quad.length === 4 && R() > 0.45
          ? (R() > 0.5 ? [[quad[0], quad[1], quad[2]], [quad[0], quad[2], quad[3]]] : [[quad[0], quad[1], quad[3]], [quad[1], quad[2], quad[3]]])
          : [quad];
        for (const poly of polys) {
          const c0 = poly.reduce((s, p) => ({ x: s.x + p.x / poly.length, y: s.y + p.y / poly.length }), { x: 0, y: 0 });
          const dist = Math.hypot(c0.x, c0.y);
          shards.push({
            pts: poly.map((p) => ({ x: p.x - c0.x, y: p.y - c0.y })),
            c: c0,
            dist,
            sp: (260 + dist / u * 0.9 + R() * 320) * u,
            rot: (R() - 0.5) * 5,
            tint: R() > 0.7 ? PASTEL[Math.floor(R() * PASTEL.length)] : null,
            delay: dist / (1600 * u) * 0.12,
          });
        }
      }
    }
    const crackEdges = [];
    for (let k = 1; k < RINGS.length; k += 1) {
      for (let j = 0; j < NA; j += 1) {
        const a = verts[k][j];
        const b = verts[k][(j + 1) % NA];
        const pIn = verts[k - 1][k === 1 ? 0 : j];
        crackEdges.push({ a, b, d: Math.hypot(a.x, a.y) });
        crackEdges.push({ a: pIn, b: a, d: Math.hypot(pIn.x, pIn.y) });
      }
    }

    // --- corruption grid ---
    const cell = Math.max(18, Math.round(84 * u));
    const cols = Math.ceil(W / cell);
    const rows = Math.ceil(H / cell);
    const cells = [];
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const x = c * cell;
        const y = r * cell;
        const e = Math.min(x + cell / 2, W - x - cell / 2, (y + cell / 2) * 1.6, (H - y - cell / 2) * 1.6) / (Math.min(W, H * 1.6) / 2);
        cells.push({ x, y, tAct: 10.7 + clamp(e) * 3.1 + R() * 0.45, g: Math.floor(R() * 1000), dense: R() });
      }
    }
    let redAtlas = null;
    let paleAtlas = null;

    // --- boss world ---
    const rays = Array.from({ length: 16 }, (_, i) => ({ a: (i / 16) * TAU + R() * 0.3, w: 0.03 + R() * 0.07, sp: (R() - 0.5) * 0.25, al: 0.25 + R() * 0.5 }));
    const embers = Array.from({ length: 70 }, () => ({ x: R(), y: R(), sp: 40 + R() * 140, g: Math.floor(R() * 999), s: 10 + R() * 22, ph: R() * TAU }));

    // ---------------------------------------------------------------------------------
    function drawLockedCard(g, t) {
      const fadeIn = E.outCubic(seg(t, 0.0, 0.9));
      g.fillStyle = '#000';
      g.fillRect(0, 0, W, H);
      g.globalAlpha = fadeIn;
      const bg = g.createRadialGradient(cx, cy, 0, cx, cy, Math.hypot(W, H) * 0.55);
      bg.addColorStop(0, '#ffffff');
      bg.addColorStop(1, '#e7ecf8');
      g.fillStyle = bg;
      g.fillRect(0, 0, W, H);
      // faint hex grid
      g.strokeStyle = 'rgba(160, 175, 215, 0.22)';
      g.lineWidth = 1.5 * u;
      const hr = 64 * u;
      const hw = hr * Math.sqrt(3);
      g.beginPath();
      for (let row = -1; row * hr * 1.5 < H + hr; row += 1) {
        for (let col = -1; col * hw < W + hw; col += 1) {
          const x = col * hw + (row % 2 ? hw / 2 : 0);
          const y = row * hr * 1.5;
          for (let k = 0; k < 6; k += 1) {
            const a = (k / 6) * TAU + Math.PI / 6;
            const xx = x + Math.cos(a) * hr;
            const yy = y + Math.sin(a) * hr;
            if (k === 0) g.moveTo(xx, yy);
            else g.lineTo(xx, yy);
          }
          g.closePath();
        }
      }
      g.stroke();

      // heartbeat
      const beat = (tt) => Math.exp(-Math.pow((t - tt) / 0.07, 2));
      const pulse = beat(0.72) + 0.7 * beat(0.94) + beat(1.6) + 0.7 * beat(1.82);
      const burst = seg(t, 2.22, 2.6);
      if (burst < 1) {
        const sc = (1 + pulse * 0.035) * (1 + burst * 0.25);
        const cw = 400 * u;
        const ch = 540 * u;
        g.save();
        g.globalAlpha = fadeIn * (1 - E.inQuad(burst));
        g.translate(cx, cy);
        g.scale(sc, sc);
        // halo
        const halo = glowSprite('103, 240, 214', 512);
        g.globalAlpha *= 0.35 + pulse * 0.5;
        g.drawImage(halo, -cw * 1.1, -ch * 0.95, cw * 2.2, ch * 1.9);
        g.globalAlpha = fadeIn * (1 - E.inQuad(burst));
        rrect(g, -cw / 2, -ch / 2, cw, ch, 26 * u);
        const cg = g.createLinearGradient(0, -ch / 2, 0, ch / 2);
        cg.addColorStop(0, 'rgba(255,255,255,0.97)');
        cg.addColorStop(1, 'rgba(232, 238, 252, 0.97)');
        g.fillStyle = cg;
        g.fill();
        g.lineWidth = 3 * u;
        g.strokeStyle = '#cfd7ec';
        g.stroke();
        // jacket slot
        rrect(g, -150 * u, -205 * u, 300 * u, 300 * u, 14 * u);
        g.fillStyle = '#eef1f9';
        g.fill();
        g.strokeStyle = '#d6dcee';
        g.stroke();
        // lock glyph
        g.strokeStyle = '#a9b3cf';
        g.lineWidth = 16 * u;
        g.lineCap = 'round';
        g.beginPath();
        g.arc(0, -78 * u, 48 * u, Math.PI, 0);
        g.lineTo(48 * u, -50 * u);
        g.moveTo(-48 * u, -78 * u);
        g.lineTo(-48 * u, -50 * u);
        g.stroke();
        rrect(g, -74 * u, -52 * u, 148 * u, 112 * u, 14 * u);
        g.fillStyle = '#a9b3cf';
        g.fill();
        g.fillStyle = '#eef1f9';
        g.beginPath();
        g.arc(0, -4 * u, 13 * u, 0, TAU);
        g.fill();
        g.fillRect(-5 * u, -4 * u, 10 * u, 32 * u);
        // title + difficulty
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillStyle = '#8f99b8';
        g.font = `900 ${54 * u}px ${SANS}`;
        spacedText(g, '?????', 0, 150 * u, 10 * u);
        rrect(g, -110 * u, 196 * u, 220 * u, 46 * u, 23 * u);
        g.fillStyle = '#b9c1d9';
        g.fill();
        g.fillStyle = '#ffffff';
        g.font = `800 ${26 * u}px ${SANS}`;
        spacedText(g, '? ? ?', 0, 220 * u, 4 * u);
        // scan line
        const sy = lerp(-ch / 2, ch / 2, (t * 0.7) % 1);
        g.fillStyle = 'rgba(103, 240, 214, 0.25)';
        g.fillRect(-cw / 2, sy, cw, 3 * u);
        // cracks
        const cp = seg(t, 1.98, 2.24);
        if (cp > 0) {
          g.strokeStyle = 'rgba(120, 130, 170, 0.85)';
          g.lineWidth = 2.5 * u;
          g.beginPath();
          const CR = rng(77);
          for (let k = 0; k < 7; k += 1) {
            let x = (CR() - 0.5) * 40 * u;
            let y = (CR() - 0.5) * 40 * u;
            const a0 = (k / 7) * TAU + CR();
            g.moveTo(x, y);
            const nSeg = Math.ceil(6 * cp);
            for (let s = 0; s < nSeg; s += 1) {
              x += Math.cos(a0 + (CR() - 0.5) * 0.9) * 46 * u;
              y += Math.sin(a0 + (CR() - 0.5) * 0.9) * 46 * u;
              g.lineTo(x, y);
            }
          }
          g.stroke();
        }
        g.restore();
      }
      // dissolve into light shards
      if (burst > 0) {
        const PR = rng(909);
        for (let k = 0; k < 90; k += 1) {
          const a = PR() * TAU;
          const sp = (300 + PR() * 900) * u;
          const lt = E.outCubic(burst);
          const x = cx + Math.cos(a) * sp * lt + (PR() - 0.5) * 300 * u;
          const y = cy + Math.sin(a) * sp * lt * 0.7 - 260 * u * lt + (PR() - 0.5) * 400 * u;
          const s = (10 + PR() * 26) * u * (1 - burst * 0.5);
          g.globalAlpha = Math.min(1, (1 - burst) * 1.4) * fadeIn;
          g.fillStyle = `rgba(${PASTEL[k % PASTEL.length]}, 1)`;
          g.save();
          g.translate(x, y);
          g.rotate(a + burst * 4);
          g.fillRect(-s / 2, -s / 2, s, s);
          g.restore();
        }
        g.globalAlpha = 1;
        g.fillStyle = `rgba(255,255,255,${Math.sin(burst * Math.PI) * 0.6})`;
        g.fillRect(0, 0, W, H);
      }
      g.globalAlpha = 1;
    }

    function drawWhiteWorld(g, t, tint) {
      const bg = g.createRadialGradient(cx, cy * 0.9, 0, cx, cy, Math.hypot(W, H) * 0.6);
      bg.addColorStop(0, '#ffffff');
      bg.addColorStop(0.7, tint ? `rgba(${tint},1)` : '#f3f6ff');
      bg.addColorStop(1, '#e6ecfb');
      g.fillStyle = bg;
      g.fillRect(0, 0, W, H);
      // drifting prisms
      const PR = rng(31337);
      for (let k = 0; k < 9; k += 1) {
        const bx = PR() * W;
        const by = PR() * H;
        const s = (180 + PR() * 380) * u;
        const rot = PR() * TAU + t * (PR() - 0.5) * 0.3;
        const dx = Math.sin(t * 0.35 + k) * 40 * u;
        const col = PASTEL[k % PASTEL.length];
        g.save();
        g.translate(bx + dx, by + Math.cos(t * 0.3 + k) * 30 * u);
        g.rotate(rot);
        g.beginPath();
        g.moveTo(0, -s * 0.6);
        g.lineTo(s * 0.52, s * 0.3);
        g.lineTo(-s * 0.52, s * 0.3);
        g.closePath();
        const pg = g.createLinearGradient(-s / 2, -s / 2, s / 2, s / 2);
        pg.addColorStop(0, `rgba(${col},0.10)`);
        pg.addColorStop(1, 'rgba(255,255,255,0)');
        g.fillStyle = pg;
        g.fill();
        g.lineWidth = 1.6 * u;
        g.strokeStyle = `rgba(${col},0.28)`;
        g.stroke();
        g.restore();
      }
      // light shafts
      g.save();
      g.globalCompositeOperation = 'lighter';
      for (let k = 0; k < 4; k += 1) {
        const x = ((k * 0.31 + t * 0.025) % 1.2 - 0.1) * W;
        const gr = g.createLinearGradient(x - 90 * u, 0, x + 90 * u, 0);
        gr.addColorStop(0, 'rgba(255,255,255,0)');
        gr.addColorStop(0.5, 'rgba(255,255,255,0.35)');
        gr.addColorStop(1, 'rgba(255,255,255,0)');
        g.fillStyle = gr;
        g.setTransform(1, 0, -0.45, 1, 0, 0);
        g.fillRect(x - 90 * u, 0, 180 * u, H);
        g.setTransform(1, 0, 0, 1, 0, 0);
      }
      g.restore();
    }

    function dayProgress(t) {
      const p = seg(t, 2.8, 5.6);
      // slow start, rush through the middle, settle on 500
      return p < 0.75 ? 0.8 * E.inCubic(p / 0.75) : 0.8 + 0.2 * E.outExpo((p - 0.75) / 0.25);
    }
    function dayValue(t) {
      return Math.max(1, Math.round(1 + (CONTENT.days - 1) * dayProgress(t)));
    }
    // 「从十几个人到四百多人」: 13 names at DAY 1, all ~455 members shining at 100% by DAY 500
    function populationAt(t) {
      return lerp(13, totalN + starFadeSpan, Math.pow(dayProgress(t), 1.08));
    }
    function starAlpha(s, t) {
      if (s.me) return E.outCubic(seg(t, 4.2, 4.7));
      if (s.order < 13) return E.outCubic(seg(t, 2.5 + s.order * 0.05, 3.0 + s.order * 0.05));
      return E.outCubic(clamp((populationAt(t) - s.order) / starFadeSpan));
    }

    function starPos(s, t, warp) {
      let x = cx + s.bx * u + Math.sin(t * 0.8 + s.ph) * s.wob * u;
      let y = cy + s.by * u + Math.cos(t * 0.7 + s.ph) * s.wob * u;
      if (warp > 0) {
        const depthBoost = s.layer === 0 ? 3.2 : s.layer === 1 ? 4.2 : 5.2;
        const k = 1 + E.inExpo(warp) * depthBoost;
        x = cx + (x - cx) * k;
        y = cy + (y - cy) * k;
      }
      return { x, y };
    }

    function drawMemory(g, t) {
      drawWhiteWorld(g, t, null);
      const warp = seg(t, 6.85, 7.6);
      const day = dayValue(t);
      const textFade = 1 - E.inCubic(seg(t, 6.75, 7.2));

      // nickname stars (batched by depth layer: only 4 g.font switches per frame for 60/120fps)
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      const fadeW = 1 - warp;
      if (fadeW > 0.01) {
        let curLayer = -1;
        let spec = null;
        for (let i = 0; i < stars.length; i += 1) {
          const s = stars[i];
          const a = starAlpha(s, t);
          if (a <= 0.01) continue;
          const { x, y } = starPos(s, t, warp);
          if (warp > 0 && (x < -240 * u || x > W + 240 * u || y < -90 * u || y > H + 90 * u)) continue;
          if (s.layer !== curLayer) {
            curLayer = s.layer;
            spec = STAR_LAYERS[curLayer];
            g.font = `${spec.weight} ${spec.size * u}px ${SANS}`;
            g.fillStyle = spec.color;
          }
          const pop = 1 + 0.22 * (1 - a);
          const la = a * fadeW * spec.alpha;
          g.globalAlpha = la;
          const gsz = spec.glow * u * pop;
          g.drawImage(glowSprite(s.col, 64), x - gsz / 2, y - gsz / 2 - spec.glowDy * u, gsz, gsz);
          g.fillText(s.name, x, y, spec.maxW * u);
        }
        g.globalAlpha = 1;
      }

      // Soft central luminous veil so DAY 500 & subtitle stay crystal clear over 455 stars
      if (textFade > 0) {
        const appear = E.outCubic(seg(t, 2.55, 3.1));
        const lock = Math.exp(-Math.pow((t - 5.62) / 0.12, 2));
        g.save();
        g.globalAlpha = appear * textFade * 0.72;
        const veil = g.createRadialGradient(cx, cy + 5 * u, 90 * u, cx, cy + 5 * u, 470 * u);
        veil.addColorStop(0, 'rgba(255,255,255,0.96)');
        veil.addColorStop(0.62, 'rgba(248,251,255,0.72)');
        veil.addColorStop(1, 'rgba(248,251,255,0)');
        g.fillStyle = veil;
        g.fillRect(cx - 480 * u, cy - 330 * u, 960 * u, 660 * u);
        g.restore();

        g.save();
        g.globalAlpha = appear * textFade;
        g.translate(cx, cy - 20 * u);
        const sc = 1 + lock * 0.08;
        g.scale(sc, sc);
        g.fillStyle = '#8a93b4';
        g.font = `800 ${40 * u}px ${SANS}`;
        spacedText(g, 'DAY', 0, -122 * u, 22 * u);
        const fs = 190 * u;
        g.font = `900 ${fs}px ${SANS}`;
        const gr = g.createLinearGradient(0, -fs / 2, 0, fs / 2);
        gr.addColorStop(0, '#5ee8cf');
        gr.addColorStop(1, '#5aa8f2');
        g.fillStyle = gr;
        spacedText(g, String(day).padStart(3, '0'), 0, 12 * u, 14 * u);
        if (lock > 0.01) {
          g.globalAlpha = appear * textFade * lock;
          g.drawImage(glowSprite('103, 240, 214', 256), -360 * u, -260 * u, 720 * u, 520 * u);
        }
        g.restore();
        const gl = E.outCubic(seg(t, 5.75, 6.35));
        if (gl > 0) {
          g.globalAlpha = gl * textFade;
          g.fillStyle = '#6a7394';
          g.font = `700 ${42 * u}px ${SANS}`;
          spacedText(g, CONTENT.growthLine, cx, cy + 165 * u + (1 - gl) * 20 * u, 8 * u);
          g.globalAlpha = 1;
        }
      }
    }

    function drawBubble(g, b, x, y, sc, alpha) {
      const fs = 30 * u * sc;
      g.font = `700 ${fs}px ${SANS}`;
      const tw = Math.min(g.measureText(b.line).width, 900 * u * sc);
      const bw = tw + 70 * u * sc;
      const bh = 72 * u * sc;
      const av = 30 * u * sc;
      g.save();
      g.globalAlpha = alpha;
      g.translate(x, y);
      // avatar
      g.fillStyle = `rgba(${b.col},1)`;
      g.beginPath();
      g.arc(-bw / 2 - av * 1.25, -bh * 0.1, av, 0, TAU);
      g.fill();
      g.fillStyle = '#ffffff';
      g.font = `900 ${av * 1.05}px ${SANS}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(Array.from(b.who)[0] || '?', -bw / 2 - av * 1.25, -bh * 0.1 + av * 0.05);
      // name
      g.textAlign = 'left';
      g.fillStyle = 'rgba(110, 118, 150, 0.95)';
      g.font = `700 ${fs * 0.62}px ${SANS}`;
      g.fillText(b.who, -bw / 2 + 10 * u * sc, -bh / 2 - fs * 0.55);
      // bubble
      rrect(g, -bw / 2, -bh / 2, bw, bh, 22 * u * sc);
      g.fillStyle = 'rgba(255,255,255,0.96)';
      g.fill();
      g.lineWidth = 2.5 * u * sc;
      g.strokeStyle = `rgba(${b.col},0.9)`;
      g.stroke();
      g.fillStyle = '#3c4260';
      g.font = `700 ${fs}px ${SANS}`;
      g.textAlign = 'center';
      g.fillText(b.line, 0, 2 * u * sc, 900 * u * sc);
      g.restore();
    }

    function drawWarp(g, t) {
      const sp = E.inQuad(seg(t, 6.9, 10.6));
      const redTint = seg(t, 9.9, 10.6);
      drawWhiteWorld(g, t, redTint > 0 ? `${Math.round(lerp(243, 255, redTint))}, ${Math.round(lerp(246, 214, redTint))}, ${Math.round(lerp(255, 222, redTint))}` : null);
      // tunnel streaks
      const travel = 0.55 * (t - 6.9) + 2.6 * Math.pow(Math.max(0, t - 6.9), 2) * 0.18;
      g.save();
      g.lineCap = 'round';
      for (let i = 0; i < streaks.length; i += 1) {
        const s = streaks[i];
        const z = 1 - ((s.z0 + travel * s.off) % 1);
        const zz = Math.max(0.02, z);
        const r = (90 * u) / zz;
        const len = Math.min(900 * u, (40 + 700 * sp) * u / Math.sqrt(zz));
        const x1 = cx + Math.cos(s.a) * r;
        const y1 = cy + Math.sin(s.a) * r * 0.8;
        const x0 = cx + Math.cos(s.a) * Math.max(0, r - len);
        const y0 = cy + Math.sin(s.a) * Math.max(0, r - len) * 0.8;
        const a = clamp((1 - zz) * 1.4) * clamp(seg(t, 6.9, 7.4) * 2);
        g.strokeStyle = redTint > 0.5 && i % 3 === 0 ? `rgba(255, 60, 90, ${a})` : `rgba(${s.col}, ${a})`;
        g.lineWidth = s.w * u * (1.2 - zz);
        g.beginPath();
        g.moveTo(x0, y0);
        g.lineTo(x1, y1);
        g.stroke();
      }
      g.restore();
      // bubbles: born small at the vanishing point, rush past the camera
      for (const b of bubbles) {
        // linear depth keeps each quote at a readable size (~0.8-1.6x) for most of its flight
        const lt = (t - b.t0) / 1.5;
        if (lt <= 0 || lt >= 1) continue;
        const z = lerp(1, 0.2, lt);
        const sc = 0.55 / z;
        const r = (170 * u) / z;
        const x = cx + Math.cos(b.ang) * r;
        const y = cy + Math.sin(b.ang) * r * 0.62;
        const alpha = clamp(lt * 6) * (1 - E.inQuad(seg(lt, 0.78, 1)));
        drawBubble(g, b, x, y, sc, alpha);
      }
      // nickname stars streaking out at the start (layer-batched + off-screen culled)
      const warp = seg(t, 6.85, 7.6);
      if (warp < 1) {
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        let curLayer = -1;
        let spec = null;
        for (let i = 0; i < stars.length; i += 1) {
          const s = stars[i];
          const { x, y } = starPos(s, t, warp);
          if (x < -240 * u || x > W + 240 * u || y < -90 * u || y > H + 90 * u) continue;
          if (s.layer !== curLayer) {
            curLayer = s.layer;
            spec = STAR_LAYERS[curLayer];
            g.font = `${spec.weight} ${spec.size * u}px ${SANS}`;
            g.fillStyle = spec.color;
          }
          g.globalAlpha = (1 - warp) * 0.9 * spec.alpha * starAlpha(s, t);
          g.fillText(s.name, x, y, spec.maxW * u);
        }
        g.globalAlpha = 1;
      }
      // core glow pulls you in
      const core = glowSprite(redTint > 0.4 ? '255, 70, 100' : '255, 255, 255', 256);
      const cs = (260 + sp * 500) * u;
      g.globalAlpha = 0.5 + sp * 0.4;
      g.drawImage(core, cx - cs / 2, cy - cs / 2, cs, cs);
      g.globalAlpha = 1;
    }

    function drawAnomaly(g, t) {
      // Underlay: the white world frozen at the moment of the cut
      drawWhiteWorld(g, 10.6, '255, 220, 228');
      if (!redAtlas) redAtlas = buildGlyphAtlas(64, '#ff2a4d');
      if (!paleAtlas) paleAtlas = buildGlyphAtlas(64, '#ffd0da', 700);

      // corruption cells eat inward from the edges
      for (let i = 0; i < cells.length; i += 1) {
        const c = cells[i];
        if (t < c.tAct) continue;
        const age = t - c.tAct;
        const flick = hash2(i, Math.floor(t / 0.07));
        g.fillStyle = flick > 0.93 ? '#3a0010' : '#07030a';
        const grow = Math.min(1, age / 0.12);
        g.fillRect(c.x, c.y + cell * (1 - grow) * 0.5, cell + 1, cell * grow + 1);
        if (c.dense > 0.35) {
          const gi = Math.floor(hash2(c.g, Math.floor(t / 0.09)) * 997);
          drawGlyph(g, flick > 0.85 ? paleAtlas : redAtlas, gi, c.x + cell * 0.1, c.y + cell * 0.1, cell * 0.8);
        }
      }

      // cracks spreading from the center, then the countdown
      const cp = seg(t, 13.15, 14.2);
      if (cp > 0) {
        const reach = E.inQuad(cp) * 1700 * u;
        g.save();
        g.translate(cx, cy);
        g.lineCap = 'round';
        for (const e of crackEdges) {
          if (e.d > reach) continue;
          const k = clamp((reach - e.d) / (220 * u));
          g.strokeStyle = `rgba(40, 0, 12, ${0.85 * k})`;
          g.lineWidth = 3.2 * u;
          g.beginPath();
          g.moveTo(e.a.x, e.a.y);
          g.lineTo(lerp(e.a.x, e.b.x, k), lerp(e.a.y, e.b.y, k));
          g.stroke();
          g.strokeStyle = `rgba(255, 255, 255, ${0.9 * k})`;
          g.lineWidth = 1.2 * u;
          g.beginPath();
          g.moveTo(e.a.x - u, e.a.y - u);
          g.lineTo(lerp(e.a.x, e.b.x, k) - u, lerp(e.a.y, e.b.y, k) - u);
          g.stroke();
        }
        g.restore();
      }

      // WARNING bands
      if (t > 10.95 && t < 14.15) {
        const on = Math.floor((t - 10.95) / 0.125) % 2 === 0;
        const bh = 74 * u;
        for (const [y, dir] of [[64 * u, 1], [H - 64 * u - bh, -1]]) {
          g.fillStyle = on ? '#d6123c' : '#7a0019';
          g.fillRect(0, y, W, bh);
          g.fillStyle = '#ffe9ee';
          g.font = `900 ${40 * u}px ${SANS}`;
          g.textBaseline = 'middle';
          g.textAlign = 'left';
          const unit = 520 * u;
          const off = ((t * 380 * u * dir) % unit + unit) % unit;
          for (let x = -unit + off; x < W + unit; x += unit) {
            // warning triangle
            g.beginPath();
            g.moveTo(x + 30 * u, y + 14 * u);
            g.lineTo(x + 58 * u, y + bh - 14 * u);
            g.lineTo(x + 2 * u, y + bh - 14 * u);
            g.closePath();
            g.fill();
            g.fillStyle = on ? '#d6123c' : '#7a0019';
            g.fillRect(x + 27 * u, y + 30 * u, 6 * u, 16 * u);
            g.fillRect(x + 27 * u, y + 50 * u, 6 * u, 6 * u);
            g.fillStyle = '#ffe9ee';
            spacedText(g, 'WARNING', x + 220 * u, y + bh / 2 + 2 * u, 10 * u);
          }
        }
      }

      // 3 · 2 · 1
      const marks = [[12.0, '3'], [12.6, '2'], [13.2, '1']];
      for (const [t0, label] of marks) {
        const lt = t - t0;
        if (lt < 0 || lt > 0.58) continue;
        const punch = 1 + 0.5 * Math.exp(-lt * 14);
        const a = 1 - E.inQuad(seg(lt, 0.36, 0.58));
        const fs = 320 * u * punch;
        g.font = `900 ${fs}px ${SANS}`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        const j = 10 * u * (0.4 + Math.exp(-lt * 8));
        g.globalAlpha = a * 0.85;
        g.fillStyle = '#ff1f4b';
        g.fillText(label, cx - j, cy);
        g.fillStyle = '#29e6ff';
        g.fillText(label, cx + j, cy + 2 * u);
        g.globalAlpha = a;
        g.fillStyle = '#0b0308';
        g.fillText(label, cx, cy);
        g.globalAlpha = 1;
      }

      // tearing: violent at the cut, recurring hiccups, building to the shatter
      let tear = Math.max(0, 1 - (t - 10.6) / 0.35);
      if (hash2(3, Math.floor(t / 0.1)) > 0.8) tear = Math.max(tear, 0.45);
      tear = Math.max(tear, seg(t, 13.6, 14.2));
      tearFrame(g, scratch, W, H, tear, t, 29, true);
      if (t - 10.6 < 0.08) {
        g.fillStyle = `rgba(255, 30, 70, ${0.6 * (1 - (t - 10.6) / 0.08)})`;
        g.fillRect(0, 0, W, H);
      }
    }

    function drawBossWorld(g, t) {
      const bg = g.createRadialGradient(cx, cy, 0, cx, cy, Math.hypot(W, H) * 0.62);
      bg.addColorStop(0, '#3a0a22');
      bg.addColorStop(0.45, '#170511');
      bg.addColorStop(1, '#050208');
      g.fillStyle = bg;
      g.fillRect(0, 0, W, H);
      // rotating crimson rays
      g.save();
      g.globalCompositeOperation = 'lighter';
      g.translate(cx, cy);
      const charge = seg(t, 17.0, 19.0);
      for (const r of rays) {
        const a = r.a + t * r.sp;
        const len = Math.hypot(W, H);
        const gr = g.createLinearGradient(0, 0, Math.cos(a) * len, Math.sin(a) * len);
        gr.addColorStop(0, `rgba(255, 50, 90, ${r.al * (0.35 + charge * 0.6)})`);
        gr.addColorStop(1, 'rgba(255, 50, 90, 0)');
        g.fillStyle = gr;
        g.beginPath();
        g.moveTo(0, 0);
        g.lineTo(Math.cos(a - r.w) * len, Math.sin(a - r.w) * len);
        g.lineTo(Math.cos(a + r.w) * len, Math.sin(a + r.w) * len);
        g.closePath();
        g.fill();
      }
      g.restore();
      // embers: red glyphs drifting up (pulled inward while charging)
      if (!redAtlas) redAtlas = buildGlyphAtlas(64, '#ff2a4d');
      for (let i = 0; i < embers.length; i += 1) {
        const e = embers[i];
        let x = e.x * W + Math.sin(t * 1.3 + e.ph) * 20 * u;
        let y = ((e.y * H - (t - 14.2) * e.sp * u) % H + H) % H;
        if (charge > 0) {
          const k = E.inCubic(charge);
          x = lerp(x, cx, k * 0.85);
          y = lerp(y, cy, k * 0.85);
        }
        g.globalAlpha = 0.35 + 0.4 * hash2(i, Math.floor(t / 0.15));
        drawGlyph(g, redAtlas, e.g + Math.floor(t / 0.12), x, y, e.s * u);
      }
      g.globalAlpha = 1;
    }

    function drawShards(g, t) {
      const st = t - 14.2;
      if (st < 0 || st > 1.4) return;
      g.save();
      g.translate(cx, cy);
      for (const s of shards) {
        const lt = Math.max(0, st - s.delay);
        const a = 1 - E.inQuad(clamp(lt / 1.1));
        if (a <= 0) continue;
        const dirx = s.dist > 0 ? s.c.x / s.dist : 0;
        const diry = s.dist > 0 ? s.c.y / s.dist : 1;
        const x = s.c.x + dirx * s.sp * lt + 0;
        const y = s.c.y + diry * s.sp * lt + 260 * u * lt * lt;
        g.save();
        g.translate(x, y);
        g.rotate(s.rot * lt);
        const sc = 1 + lt * 0.35;
        g.scale(sc, sc);
        g.beginPath();
        s.pts.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
        g.closePath();
        g.globalAlpha = a;
        g.fillStyle = s.tint ? `rgba(${s.tint}, 0.55)` : '#f7f9ff';
        g.fill();
        g.lineWidth = 2 * u;
        g.strokeStyle = 'rgba(255,255,255,0.95)';
        g.stroke();
        g.restore();
      }
      g.restore();
      g.globalAlpha = 1;
    }

    function drawReveal(g, t) {
      drawBossWorld(g, t);
      const cover = ASSETS.cover;
      const charge = seg(t, 17.2, 19.0);
      const zoom = 1 + 0.07 * E.inCubic(charge);
      let shx = 0;
      let shy = 0;
      const shake = Math.exp(-Math.max(0, t - 14.2) * 5) * 22 + Math.exp(-Math.max(0, t - 15.6) * 7) * (t > 15.6 ? 18 : 0) + charge * 9;
      if (shake > 0.2) {
        shx = Math.sin(t * 97) * shake * u;
        shy = Math.cos(t * 83) * shake * u * 0.7;
      }
      g.save();
      g.translate(cx + shx, cy + shy);
      g.scale(zoom, zoom);
      g.translate(-cx, -cy);

      // subtitle 一切的终章
      const sa = seg(t, 14.85, 15.5);
      if (sa > 0) {
        g.globalAlpha = E.outCubic(sa);
        g.fillStyle = '#ffd9e2';
        g.font = `800 ${52 * u}px ${SANS}`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        const tag = sa < 1 ? scramble(CONTENT.bossTag, t, sa, 5) : CONTENT.bossTag;
        g.drawImage(glowSprite('255, 40, 80', 256), cx - 330 * u, cy - 470 * u, 660 * u, 160 * u);
        spacedText(g, tag, cx, cy - 392 * u, 26 * u);
        g.globalAlpha = 1;
      }

      // jacket card
      const ja = seg(t, 15.0, 15.65);
      if (ja > 0) {
        const s = 360 * u * (0.55 + 0.45 * E.outBack(ja));
        const jx = cx - s / 2;
        const jy = cy - 140 * u - s / 2;
        g.save();
        g.globalAlpha = clamp(ja * 2);
        g.drawImage(glowSprite('255, 40, 90', 256), cx - s * 1.0, cy - 140 * u - s * 1.0, s * 2, s * 2);
        const split = 14 * u * Math.exp(-(t - 15.0) * 4) + (hash2(9, Math.floor(t / 0.1)) > 0.85 ? 8 * u : 0);
        if (cover) {
          if (split > 0.5) {
            g.globalCompositeOperation = 'lighter';
            g.globalAlpha = 0.5;
            g.drawImage(cover, jx - split, jy, s, s);
            g.drawImage(cover, jx + split, jy, s, s);
            g.globalCompositeOperation = 'source-over';
            g.globalAlpha = clamp(ja * 2);
          }
          g.drawImage(cover, jx, jy, s, s);
        } else {
          const pg = g.createLinearGradient(jx, jy, jx + s, jy + s);
          pg.addColorStop(0, '#ffffff');
          pg.addColorStop(1, '#ffd0e4');
          g.fillStyle = pg;
          g.fillRect(jx, jy, s, s);
        }
        g.lineWidth = 6 * u;
        g.strokeStyle = '#ff3a66';
        g.strokeRect(jx, jy, s, s);
        // scanlines over the jacket
        g.fillStyle = 'rgba(40, 0, 20, 0.18)';
        for (let y = jy; y < jy + s; y += 6 * u) g.fillRect(jx, y, s, 2 * u);
        g.restore();
      }

      // YOUNITHM title slam
      const ta = seg(t, 15.55, 15.75);
      if (ta > 0) {
        const punch = 1 + 0.45 * Math.exp(-(t - 15.55) * 9);
        const fs = 150 * u * punch;
        g.save();
        g.translate(cx, cy + 178 * u);
        g.font = `900 ${fs}px ${SANS}`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        const j = (16 * Math.exp(-(t - 15.55) * 5) + (hash2(4, Math.floor(t / 0.09)) > 0.82 ? 7 : 0)) * u;
        g.globalAlpha = ta * 0.9;
        g.globalCompositeOperation = 'lighter';
        g.fillStyle = '#ff1f4b';
        spacedText(g, CONTENT.bossTitle, -j, 0, 18 * u * punch);
        g.fillStyle = '#25d8ff';
        spacedText(g, CONTENT.bossTitle, j, 0, 18 * u * punch);
        g.globalCompositeOperation = 'source-over';
        g.globalAlpha = ta;
        g.fillStyle = '#ffffff';
        spacedText(g, CONTENT.bossTitle, 0, 0, 18 * u * punch);
        g.restore();
      }
      // artist + scrambled difficulty pill
      const aa = seg(t, 16.15, 16.6);
      if (aa > 0) {
        g.globalAlpha = E.outCubic(aa);
        g.fillStyle = '#e6b8c6';
        g.font = `700 ${34 * u}px ${SANS}`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        spacedText(g, CONTENT.bossArtist, cx, cy + 272 * u, 10 * u);
        g.globalAlpha = 1;
      }
      const da = seg(t, 16.4, 16.8);
      if (da > 0) {
        const pw = 380 * u;
        const ph = 60 * u;
        const px = cx - pw / 2;
        const py = cy + 322 * u;
        g.save();
        g.globalAlpha = E.outCubic(da);
        rrect(g, px, py, pw, ph, ph / 2);
        const pg = g.createLinearGradient(px, 0, px + pw, 0);
        pg.addColorStop(0, '#7a1bd6');
        pg.addColorStop(1, '#e0143c');
        g.fillStyle = pg;
        g.fill();
        g.lineWidth = 2.5 * u;
        g.strokeStyle = 'rgba(255,255,255,0.7)';
        g.stroke();
        g.fillStyle = '#ffffff';
        g.font = `900 ${30 * u}px ${MONO}`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        // never fully resolves: the difficulty stays corrupted until YOUNITHM is cleared
        const txt = `${scramble(CONTENT.bossDiff, t, 0.55, 17)}  ${scramble(CONTENT.bossLevel, t, 0.2, 23)}`;
        g.fillText(txt, cx, py + ph / 2 + 2 * u);
        g.restore();
      }
      g.restore();

      drawShards(g, t);
      // impact flashes
      const f1 = Math.exp(-Math.max(0, t - 14.2) * 9) * (t >= 14.2 ? 1 : 0);
      const f2 = Math.exp(-Math.max(0, t - 15.55) * 10) * (t >= 15.55 ? 0.55 : 0);
      if (f1 > 0.01) {
        g.fillStyle = `rgba(255, 245, 248, ${f1})`;
        g.fillRect(0, 0, W, H);
      }
      if (f2 > 0.01) {
        g.fillStyle = `rgba(255, 60, 100, ${f2 * 0.5})`;
        g.fillRect(0, 0, W, H);
      }
      // glitch hiccups on the reveal
      let tear = 0;
      if (t > 15.2 && hash2(12, Math.floor(t / 0.12)) > 0.86) tear = 0.35;
      tear = Math.max(tear, charge * 0.5);
      if (tear > 0) tearFrame(g, scratch, W, H, tear, t, 41, true);
      // charge core + final white flash
      if (charge > 0) {
        const core = glowSprite('255, 255, 255', 256);
        const cs = (200 + 2600 * E.inExpo(charge)) * u;
        g.globalAlpha = 0.4 + 0.6 * charge;
        g.drawImage(core, cx - cs / 2, cy - cs / 2, cs, cs);
        g.globalAlpha = 1;
      }
      const wf = E.inQuad(seg(t, 18.75, 19.2));
      if (wf > 0) {
        g.fillStyle = `rgba(255,255,255,${wf})`;
        g.fillRect(0, 0, W, H);
      }
    }

    function draw(g, t) {
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'source-over';
      if (t < 2.45) {
        drawLockedCard(g, t);
      } else if (t < 6.9) {
        drawMemory(g, t);
        const wIn = 1 - seg(t, 2.45, 2.9);
        if (wIn > 0) {
          g.fillStyle = `rgba(255,255,255,${wIn})`;
          g.fillRect(0, 0, W, H);
        }
      } else if (t < 10.6) {
        drawWarp(g, t);
      } else if (t < 14.2) {
        drawAnomaly(g, t);
      } else {
        drawReveal(g, t);
      }
      if (t < 14.2) drawPressure(g, t);
    }

    // ---- pressure: heartbeat vignette, red-black erosion, countdown impacts, blackout before the reveal ----
    const HEART = unlockHeartbeats();
    const erosionSeeds = Array.from({ length: 22 }, (_, i) => ({ a: (i / 22) * TAU + R() * 0.2, r: 0.5 + R() * 0.5, s: 0.6 + R() * 0.8 }));
    function heartPulse(t) {
      let p = 0;
      for (const b of HEART) {
        const dt = t - b.t;
        if (dt < 0) break;
        if (dt < 0.5) p = Math.max(p, b.g * Math.exp(-dt * 8));
      }
      return p;
    }
    function impactAt(t) {
      let k = 0;
      for (const t0 of [10.6, 12.0, 12.6, 13.2]) {
        const dt = t - t0;
        if (dt >= 0 && dt < 0.5) k = Math.max(k, Math.exp(-dt * 9));
      }
      return k;
    }
    function drawPressure(g, t) {
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'source-over';
      const pulse = heartPulse(t);
      const stage = t < 2.45 ? 0 : t < 6.9 ? 1 : t < 10.6 ? 2 : 3;
      const build = stage === 3 ? seg(t, 10.6, 13.9) : stage === 2 ? seg(t, 6.9, 10.6) * 0.5 : 0;
      // heartbeat vignette: black at first, bleeding into dark red as the anomaly takes over
      const base = [0.32, 0.12, 0.3, 0.42][stage];
      const va = Math.min(0.92, base + pulse * (stage === 1 ? 0.22 : 0.55) + build * 0.35);
      const red = stage >= 2 ? Math.round(40 + 60 * Math.max(build, pulse * 0.6)) : 0;
      const vg = g.createRadialGradient(cx, cy, Math.min(W, H) * (0.36 - pulse * 0.08 - build * 0.12), cx, cy, Math.hypot(W, H) * 0.6);
      vg.addColorStop(0, `rgba(${red}, 0, ${Math.round(red * 0.25)}, 0)`);
      vg.addColorStop(0.65, `rgba(${red}, 0, ${Math.round(red * 0.25)}, ${va * 0.55})`);
      vg.addColorStop(1, `rgba(${Math.round(red * 0.5)}, 0, 4, ${va})`);
      g.fillStyle = vg;
      g.fillRect(0, 0, W, H);
      // red-black erosion creeping in from the edges during the anomaly
      if (stage >= 2) {
        const reach = stage === 3 ? 0.18 + 0.34 * E.inQuad(build) : 0.1 * build;
        for (let i = 0; i < erosionSeeds.length; i += 1) {
          const e = erosionSeeds[i];
          const wob = 0.5 + 0.5 * Math.sin(t * (1.3 + e.s) + i);
          const rr = Math.hypot(W, H) * (0.62 - reach * e.r * (0.7 + 0.3 * wob) - pulse * 0.03);
          const x = cx + Math.cos(e.a) * rr;
          const y = cy + Math.sin(e.a) * rr * 0.8;
          const rad = Math.min(W, H) * (0.2 + 0.18 * e.s * (reach + pulse * 0.4));
          const sp = glowSprite(hash2(i, Math.floor(t / 0.11)) > 0.9 ? '120, 0, 24' : '18, 0, 6', 64);
          g.globalAlpha = Math.min(0.95, 0.35 + reach * 1.2);
          g.drawImage(sp, x - rad, y - rad, rad * 2, rad * 2);
        }
        g.globalAlpha = 1;
      }
      // scanlines that thicken with the pressure
      if (stage >= 2) {
        g.fillStyle = `rgba(0, 0, 0, ${0.06 + 0.1 * build})`;
        const step = Math.max(3, Math.round(4 * u * 2));
        for (let y = (Math.floor(t * 60) % step); y < H; y += step) g.fillRect(0, y, W, Math.max(1, step * 0.35));
      }
      // countdown impacts: red flash + shake
      const hit = impactAt(t);
      if (hit > 0.01) {
        g.fillStyle = `rgba(200, 0, 40, ${0.32 * hit})`;
        g.fillRect(0, 0, W, H);
      }
      const shake = (stage >= 2 ? pulse * 6 : pulse * 2.5) + hit * 26 + (stage === 3 ? build * 3 : 0);
      if (shake > 0.6) {
        const sx = (hash2(7, Math.floor(t / 0.033)) - 0.5) * 2 * shake * u * 2;
        const sy = (hash2(9, Math.floor(t / 0.033)) - 0.5) * 2 * shake * u * 2;
        const sc = scratch.getContext('2d');
        sc.globalCompositeOperation = 'copy';
        sc.drawImage(g.canvas, 0, 0);
        sc.globalCompositeOperation = 'source-over';
        g.fillStyle = '#050006';
        g.fillRect(0, 0, W, H);
        g.drawImage(scratch, sx, sy);
      }
      // the breath before the shatter: everything goes black and silent
      if (t >= UNLOCK_SILENCE[0]) {
        const k = seg(t, UNLOCK_SILENCE[0], UNLOCK_SILENCE[0] + 0.05);
        g.fillStyle = `rgba(0, 0, 0, ${k})`;
        g.fillRect(0, 0, W, H);
        const glow = seg(t, UNLOCK_SILENCE[0] + 0.08, UNLOCK_SILENCE[1]);
        if (glow > 0) {
          g.globalAlpha = glow * 0.5;
          const sp = glowSprite('255, 30, 70', 64);
          const rad = Math.min(W, H) * 0.06 * (1 + glow);
          g.drawImage(sp, cx - rad, cy - rad, rad * 2, rad * 2);
          g.globalAlpha = 1;
        }
      }
    }

    return { duration: DUR.unlock, draw };
  }

  // =====================================================================================
  // CREDITS（约 128s）：黑屏 → 纯白几何底 → 左侧双列名单滚动 + 右侧插画/纪念卡片轮播 → 寄语 → 标题 → 黑
  // 文字、分组与图片全部来自 credits_config.js（window.FINALE_CREDITS）。
  // =====================================================================================
  function creditsConfig() {
    const C = window.FINALE_CREDITS || {};
    return {
      duration: Math.max(60, Number(C.duration) || 128),
      title: C.title || '排位群终章',
      subtitle: C.subtitle || '',
      sections: Array.isArray(C.sections) ? C.sections : [],
      thanks: C.thanks || null,
      closing: Array.isArray(C.closing) ? C.closing : [],
      images: Array.isArray(C.images) ? C.images : [],
      music: C.music || {},
    };
  }

  function buildHexTile(u) {
    // Isometric hexagon / cube line lattice, as faint as Arcaea's white credits backdrop.
    const r = Math.round(34 * u);
    const w = Math.round(r * Math.sqrt(3));
    const h = r * 3;
    const c = makeCanvas(w, h);
    const g = c.getContext('2d');
    g.strokeStyle = 'rgba(150, 156, 180, 0.16)';
    g.lineWidth = Math.max(1, u * 0.9);
    const hex = (cx, cy) => {
      g.beginPath();
      for (let i = 0; i < 6; i += 1) {
        const a = Math.PI / 6 + i * Math.PI / 3;
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r;
        if (i === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
      g.closePath();
      g.stroke();
      // inner cube edges
      g.beginPath();
      g.moveTo(cx, cy);
      g.lineTo(cx, cy - r);
      g.moveTo(cx, cy);
      g.lineTo(cx + Math.cos(Math.PI / 6) * r, cy + Math.sin(Math.PI / 6) * r);
      g.moveTo(cx, cy);
      g.lineTo(cx - Math.cos(Math.PI / 6) * r, cy + Math.sin(Math.PI / 6) * r);
      g.stroke();
    };
    hex(w / 2, r);
    hex(0, r * 2.5);
    hex(w, r * 2.5);
    hex(0, -r * 0.5);
    hex(w, -r * 0.5);
    hex(w / 2, r * 4);
    return c;
  }

  const PINYIN_BOUNDS = [
    ['A', '阿'], ['B', '芭'], ['C', '擦'], ['D', '搭'], ['E', '蛾'], ['F', '发'], ['G', '噶'],
    ['H', '哈'], ['J', '击'], ['K', '喀'], ['L', '垃'], ['M', '妈'], ['N', '拿'], ['O', '哦'],
    ['P', '啪'], ['Q', '期'], ['R', '然'], ['S', '撒'], ['T', '塌'], ['W', '挖'], ['X', '昔'],
    ['Y', '压'], ['Z', '匝'],
  ];

  function sortMembersByInitial(list) {
    let coll;
    try {
      coll = new Intl.Collator('zh-Hans-CN-u-co-pinyin', { sensitivity: 'base', numeric: true });
    } catch {
      coll = { compare: (a, b) => String(a).localeCompare(String(b)) };
    }
    const keyOf = (raw) => {
      const str = String(raw || '');
      const nfkd = str.normalize ? str.normalize('NFKD') : str;
      const clean = nfkd.replace(/^[^\p{L}\p{N}]+/u, '') || str;
      const ch = clean.charAt(0);
      if (/^[A-Za-z]$/.test(ch)) return { g: 0, init: ch.toUpperCase(), clean };
      if (/^[\u4E00-\u9FFF]$/.test(ch)) {
        let init = 'A';
        for (let i = PINYIN_BOUNDS.length - 1; i >= 0; i -= 1) {
          if (coll.compare(ch, PINYIN_BOUNDS[i][1]) >= 0) {
            init = PINYIN_BOUNDS[i][0];
            break;
          }
        }
        return { g: 0, init, clean };
      }
      if (/^[0-9]$/.test(ch)) return { g: 1, init: ch, clean };
      if (/^\p{L}$/u.test(ch)) return { g: 2, init: ch.toUpperCase(), clean };
      return { g: 3, init: ch, clean };
    };
    return list.slice().sort((a, b) => {
      const ka = keyOf(a);
      const kb = keyOf(b);
      if (ka.g !== kb.g) return ka.g - kb.g;
      if (ka.init !== kb.init) return ka.init < kb.init ? -1 : 1;
      return coll.compare(ka.clean, kb.clean) || coll.compare(a, b);
    });
  }

  function fitTextFont(g, text, weight, basePx, minPx, maxW) {
    const t = String(text || '');
    const safeMax = Math.max(24, maxW);
    let px = Math.round(basePx * 2) / 2;
    g.font = `${weight} ${px}px ${SANS}`;
    const w = g.measureText(t).width;
    if (w <= safeMax || w <= 0) return { text: t, font: g.font, maxW: safeMax };
    px = Math.max(minPx, basePx * (safeMax / w) * 0.96);
    px = Math.round(px * 2) / 2;
    g.font = `${weight} ${px}px ${SANS}`;
    while (px > minPx && g.measureText(t).width > safeMax) {
      px = Math.max(minPx, px - 0.5);
      g.font = `${weight} ${px}px ${SANS}`;
    }
    return { text: t, font: g.font, maxW: safeMax };
  }

  function createCreditsScene(W, H, opts = {}) {
    const C = creditsConfig();
    const duration = C.duration;
    // Text is laid out for a 720 px tall screen; on a phone (about 400 CSS px tall in landscape) it is
    // enlarged so names stay readable, up to +40%.
    const cssH = H / Math.max(1, Number(opts.dpr) || 1);
    const u = (H / 720) * clamp(560 / Math.max(1, cssH), 1, 1.4);
    const uImg = H / 720;
    const R = rng(20270115);
    const INK = '#474b5c';
    const SOFT = '#9ba1b3';
    const T_BG0 = 1.2;
    const T_BG1 = 3.4;
    const T_SCROLL0 = 3.6;
    const T_CLOSING = duration - 22;
    const T_LOGO = duration - 11;
    const T_END0 = duration - 2.2;
    const cx = W * 0.275;
    const gap = 14 * u;
    const roleBasePx = 12 * u;
    const nameBasePx = 14.5 * u;
    const headFont = `800 ${Math.round(11 * u)}px ${SANS}`;
    const leadFont = `800 ${Math.round(14.5 * u)}px ${SANS}`;
    const gridBasePx = 12 * u;
    const roleMaxW = Math.max(48, cx - gap - W * 0.025);
    const nameMaxW = Math.max(96, W * 0.62 - (cx + gap));

    // ---- layout, measured once (auto-shrink font per entry so ZERO names are truncated with '…') ----
    const m = makeCanvas(8, 8).getContext('2d');
    const items = [];
    let y = 0;
    items.push({ type: 'title', y });
    y += 96 * u;
    for (const sec of C.sections) {
      items.push({ type: 'head', y, text: String(sec.heading || '') });
      y += 34 * u;
      for (const row of (sec.rows || [])) {
        const names = (row.names || []).map(String);
        const lines = names.map((nm) => fitTextFont(m, nm, 800, nameBasePx, 7.5 * u, nameMaxW));
        const roleFitted = fitTextFont(m, String(row.role || ''), 700, roleBasePx, 7 * u, roleMaxW);
        items.push({ type: 'row', y, role: roleFitted, names: lines });
        y += Math.max(1, lines.length) * 23 * u + 9 * u;
      }
      y += 26 * u;
    }
    if (C.thanks) {
      const th = C.thanks;
      items.push({ type: 'head', y, text: String(th.heading || 'Special Thanks') });
      y += 34 * u;
      if (th.lead) {
        items.push({ type: 'lead', y, text: String(th.lead) });
        y += 34 * u;
      }
      const rawMembers = (th.extraNames || []).map(String).concat(th.useGroupMembers ? CONTENT.nicknames.map(String) : []);
      const all = sortMembersByInitial(rawMembers);
      const cols = Math.max(1, Math.min(4, Number(th.columns) || 3));
      const gridSpanW = W * 0.56;
      const gridCx = W * 0.305;
      const colW = gridSpanW / cols;
      const cellMaxW = Math.max(36, colW - 10 * u);
      const fitted = all.map((nm) => fitTextFont(m, nm, 700, gridBasePx, 6.5 * u, cellMaxW));
      for (let i = 0; i < fitted.length; i += cols) {
        items.push({ type: 'grid', y, names: fitted.slice(i, i + cols), cols, colW, gridCx });
        y += 22 * u;
      }
      y += 30 * u;
    }
    const contentH = y;
    const travel = contentH + H * 0.9;
    const speed = travel / Math.max(10, T_CLOSING - 1.5 - T_SCROLL0);

    // ---- backdrop ----
    const tile = buildHexTile(uImg);
    let pattern = null;

    // ---- right panel images (pre-composed once each, when loaded) ----
    const PW = Math.round(W * 0.52);
    const panels = C.images.map((im, i) => ({ src: im.src, mode: im.mode === 'card' ? 'card' : 'art', caption: im.caption || '', canvas: null, i }));
    const composeArt = (img) => {
      const c = makeCanvas(PW, H);
      const g = c.getContext('2d');
      const s = Math.max(PW / img.naturalWidth, H / img.naturalHeight);
      const dw = img.naturalWidth * s;
      const dh = img.naturalHeight * s;
      g.drawImage(img, (PW - dw) / 2, (H - dh) / 2, dw, dh);
      g.globalCompositeOperation = 'destination-in';
      const gx = g.createLinearGradient(0, 0, PW, 0);
      gx.addColorStop(0, 'rgba(0,0,0,0)');
      gx.addColorStop(0.38, 'rgba(0,0,0,0.9)');
      gx.addColorStop(0.55, 'rgba(0,0,0,1)');
      gx.addColorStop(1, 'rgba(0,0,0,1)');
      g.fillStyle = gx;
      g.fillRect(0, 0, PW, H);
      const gy = g.createLinearGradient(0, 0, 0, H);
      gy.addColorStop(0, 'rgba(0,0,0,0.2)');
      gy.addColorStop(0.1, 'rgba(0,0,0,1)');
      gy.addColorStop(0.9, 'rgba(0,0,0,1)');
      gy.addColorStop(1, 'rgba(0,0,0,0.2)');
      g.fillStyle = gy;
      g.fillRect(0, 0, PW, H);
      g.globalCompositeOperation = 'source-over';
      return c;
    };
    const composeCard = (img, caption, i) => {
      const c = makeCanvas(PW, H);
      const g = c.getContext('2d');
      const maxW = PW * 0.64;
      const maxH = H * 0.62;
      const s = Math.min(maxW / img.naturalWidth, maxH / img.naturalHeight, 2.2);
      const dw = img.naturalWidth * s;
      const dh = img.naturalHeight * s;
      const pad = 10 * uImg;
      g.save();
      g.translate(PW * 0.58, H * 0.47);
      g.rotate((i % 2 ? 1 : -1) * 0.04);
      g.shadowColor = 'rgba(70, 74, 110, 0.22)';
      g.shadowBlur = 28 * u;
      g.shadowOffsetY = 10 * u;
      g.fillStyle = '#ffffff';
      rrect(g, -dw / 2 - pad, -dh / 2 - pad, dw + pad * 2, dh + pad * 2 + (caption ? 30 * u : 0), 10 * u);
      g.fill();
      g.shadowColor = 'transparent';
      g.drawImage(img, -dw / 2, -dh / 2, dw, dh);
      if (caption) {
        g.fillStyle = SOFT;
        g.font = `700 ${Math.round(13 * u)}px ${SANS}`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(caption, 0, dh / 2 + pad + 14 * u);
      }
      g.restore();
      return c;
    };
    for (const p of panels) {
      loadImage(p.src).then((img) => {
        if (!img || !img.naturalWidth) return;
        try {
          p.canvas = p.mode === 'card' ? composeCard(img, p.caption, p.i) : composeArt(img);
        } catch {}
      });
    }
    const slot = panels.length ? (T_CLOSING - T_SCROLL0) / panels.length : 1;
    const XF = 1.8; // cross-fade

    // ---- petals & stardust ----
    const petals = Array.from({ length: 34 }, () => ({
      x: R() * W,
      y: R() * H,
      vx: (8 + R() * 16) * u,
      vy: (10 + R() * 18) * u,
      s: (3 + R() * 5) * u,
      rot: R() * TAU,
      vr: (R() - 0.5) * 1.6,
      pink: R() > 0.4,
      a: 0.25 + R() * 0.35,
    }));
    const stars = Array.from({ length: 26 }, () => ({ x: R() * W, y: R() * H, s: (1.2 + R() * 2.2) * u, ph: R() * TAU, f: 0.6 + R() * 1.4 }));

    function drawBackdrop(g, t) {
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.fillStyle = '#f6f6f9';
      g.fillRect(0, 0, W, H);
      if (!pattern) pattern = g.createPattern(tile, 'repeat');
      if (pattern) {
        g.save();
        g.translate(-(t * 3 * u) % tile.width, -(t * 7 * u) % tile.height);
        g.fillStyle = pattern;
        g.fillRect(0, 0, W + tile.width, H + tile.height);
        g.restore();
      }
      const vg = g.createRadialGradient(W * 0.32, H * 0.5, H * 0.2, W * 0.4, H * 0.5, W * 0.75);
      vg.addColorStop(0, 'rgba(255,255,255,0.55)');
      vg.addColorStop(1, 'rgba(226,228,240,0.35)');
      g.fillStyle = vg;
      g.fillRect(0, 0, W, H);
    }

    function drawPanels(g, t) {
      const endFade = 1 - seg(t, T_CLOSING - 1.5, T_CLOSING + 1.0);
      if (endFade <= 0) return;
      for (let i = 0; i < panels.length; i += 1) {
        const p = panels[i];
        const t0 = T_SCROLL0 + i * slot;
        const t1 = t0 + slot;
        if (t < t0 - 0.1 || t > t1 + XF) continue;
        let a = seg(t, t0, t0 + XF);
        if (i < panels.length - 1) a *= 1 - seg(t, t1, t1 + XF);
        a *= endFade;
        if (a <= 0.003) continue;
        const k = seg(t, t0, t1 + XF);
        const scale = p.mode === 'art' ? 1.08 - 0.06 * k : 1.0 + 0.02 * k;
        const drift = (p.mode === 'art' ? -18 : -8) * u * k;
        g.save();
        g.globalAlpha = a;
        const x = W - PW;
        if (p.canvas) {
          const dw = PW * scale;
          const dh = H * scale;
          g.drawImage(p.canvas, x + (PW - dw) / 2 + drift, (H - dh) / 2, dw, dh);
        } else {
          // still loading: a soft pastel wash so the layout never jumps
          const gr = g.createLinearGradient(x, 0, W, 0);
          gr.addColorStop(0, 'rgba(230,226,245,0)');
          gr.addColorStop(1, 'rgba(214,220,244,0.7)');
          g.fillStyle = gr;
          g.fillRect(x, 0, PW, H);
        }
        g.restore();
      }
    }

    function edgeAlpha(yy) {
      const top = seg(yy, H * 0.02, H * 0.14);
      const bot = 1 - seg(yy, H * 0.86, H * 0.98);
      return Math.min(top, bot);
    }

    function drawHead(g, text, yy, a) {
      g.globalAlpha = a;
      g.font = headFont;
      g.fillStyle = SOFT;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      const w = g.measureText(text).width;
      g.fillText(text, cx, yy);
      g.strokeStyle = 'rgba(155, 161, 179, 0.7)';
      g.lineWidth = Math.max(1, u);
      g.beginPath();
      g.moveTo(cx - w / 2 - 12 * u, yy);
      g.lineTo(cx - w / 2 - 40 * u, yy);
      g.moveTo(cx + w / 2 + 12 * u, yy);
      g.lineTo(cx + w / 2 + 40 * u, yy);
      g.stroke();
    }

    function drawScroll(g, t) {
      if (t < T_SCROLL0) return;
      const off = (t - T_SCROLL0) * speed;
      const base = H * 0.96 - off;
      g.textBaseline = 'middle';
      for (const it of items) {
        const yy = base + it.y;
        if (yy < -60 * u) continue;
        if (yy > H + 60 * u) break;
        const a = edgeAlpha(yy);
        if (a <= 0.01) continue;
        if (it.type === 'title') {
          g.globalAlpha = a;
          g.fillStyle = INK;
          g.textAlign = 'center';
          g.font = `900 ${Math.round(30 * u)}px ${SANS}`;
          spacedText(g, C.title, cx, yy, 8 * u);
          if (C.subtitle) {
            g.font = `700 ${Math.round(12 * u)}px ${SANS}`;
            g.fillStyle = SOFT;
            g.fillText(C.subtitle, cx, yy + 34 * u);
          }
        } else if (it.type === 'head') {
          drawHead(g, it.text, yy, a);
        } else if (it.type === 'lead') {
          g.globalAlpha = a;
          g.font = leadFont;
          g.fillStyle = INK;
          g.textAlign = 'center';
          g.fillText(it.text, W * 0.305, yy, W * 0.56);
        } else if (it.type === 'row') {
          g.globalAlpha = a;
          g.font = it.role.font;
          g.fillStyle = SOFT;
          g.textAlign = 'right';
          g.fillText(it.role.text, cx - gap, yy, it.role.maxW);
          g.fillStyle = INK;
          g.textAlign = 'left';
          it.names.forEach((nm, k) => {
            const ny = yy + k * 23 * u;
            g.globalAlpha = edgeAlpha(ny);
            g.font = nm.font;
            g.fillText(nm.text, cx + gap, ny, nm.maxW);
          });
        } else if (it.type === 'grid') {
          g.globalAlpha = a;
          g.fillStyle = INK;
          g.textAlign = 'center';
          const x0 = it.gridCx - (it.cols - 1) * it.colW / 2;
          it.names.forEach((nm, k) => {
            g.font = nm.font;
            g.fillText(nm.text, x0 + k * it.colW, yy, nm.maxW);
          });
        }
      }
      g.globalAlpha = 1;
    }

    function drawParticles(g, t, a) {
      if (a <= 0) return;
      for (const p of petals) {
        const x = ((p.x + p.vx * t) % (W + 40 * u)) - 20 * u;
        const yy = ((p.y + p.vy * t) % (H + 40 * u)) - 20 * u;
        g.save();
        g.translate(x, yy);
        g.rotate(p.rot + p.vr * t);
        g.globalAlpha = p.a * a;
        g.fillStyle = p.pink ? '#ffc4d6' : '#c8d8ff';
        g.beginPath();
        g.ellipse(0, 0, p.s, p.s * 0.55, 0, 0, TAU);
        g.fill();
        g.restore();
      }
      for (const s of stars) {
        const tw = 0.5 + 0.5 * Math.sin(s.ph + t * s.f * TAU * 0.5);
        g.globalAlpha = a * tw * 0.8;
        g.fillStyle = '#ffffff';
        const r = s.s * (0.6 + tw * 0.6);
        g.beginPath();
        g.moveTo(s.x, s.y - r * 2);
        g.lineTo(s.x + r * 0.5, s.y);
        g.lineTo(s.x, s.y + r * 2);
        g.lineTo(s.x - r * 0.5, s.y);
        g.closePath();
        g.fill();
        g.beginPath();
        g.moveTo(s.x - r * 2, s.y);
        g.lineTo(s.x, s.y + r * 0.5);
        g.lineTo(s.x + r * 2, s.y);
        g.lineTo(s.x, s.y - r * 0.5);
        g.closePath();
        g.fill();
      }
      g.globalAlpha = 1;
    }

    function drawClosing(g, t) {
      const aIn = seg(t, T_CLOSING + 0.4, T_CLOSING + 2.6);
      const aOut = 1 - seg(t, T_LOGO - 1.6, T_LOGO);
      const a = Math.min(aIn, aOut);
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      if (a > 0.005) {
        const lines = C.closing;
        const lh = 44 * u;
        const y0 = H * 0.5 - (lines.length - 1) * lh / 2;
        lines.forEach((ln, i) => {
          const la = Math.min(a, seg(t, T_CLOSING + 0.4 + i * 1.1, T_CLOSING + 2.6 + i * 1.1));
          g.globalAlpha = la;
          g.fillStyle = INK;
          g.font = `800 ${Math.round(22 * u)}px ${SANS}`;
          g.fillText(String(ln), W / 2, y0 + i * lh + (1 - la) * 8 * u);
        });
      }
      const la = Math.min(seg(t, T_LOGO, T_LOGO + 2.2), 1 - seg(t, T_END0 - 0.6, T_END0 + 0.4));
      if (la > 0.005) {
        g.globalAlpha = la;
        g.fillStyle = INK;
        g.font = `900 ${Math.round(40 * u)}px ${SANS}`;
        spacedText(g, C.title, W / 2, H * 0.47, 14 * u);
        if (C.subtitle) {
          g.globalAlpha = la * 0.9;
          g.fillStyle = SOFT;
          g.font = `700 ${Math.round(13 * u)}px ${SANS}`;
          g.fillText(C.subtitle, W / 2, H * 0.47 + 44 * u);
        }
        g.strokeStyle = 'rgba(155, 161, 179, 0.6)';
        g.lineWidth = Math.max(1, u);
        const lw = 120 * u * E.outCubic(seg(t, T_LOGO + 0.6, T_LOGO + 3.2));
        g.globalAlpha = la;
        g.beginPath();
        g.moveTo(W / 2 - lw, H * 0.47 + 26 * u);
        g.lineTo(W / 2 + lw, H * 0.47 + 26 * u);
        g.stroke();
      }
      g.globalAlpha = 1;
    }

    return {
      duration,
      draw(g, t) {
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.globalAlpha = 1;
        if (t < T_BG0) {
          g.fillStyle = '#000';
          g.fillRect(0, 0, W, H);
          return;
        }
        drawBackdrop(g, t);
        drawPanels(g, t);
        drawScroll(g, t);
        drawParticles(g, t, seg(t, T_BG1, T_BG1 + 4) * (1 - seg(t, T_END0 - 1, T_END0)));
        drawClosing(g, t);
        const black = Math.max(1 - seg(t, T_BG0, T_BG1), seg(t, T_END0, duration - 0.15));
        if (black > 0.002) {
          g.globalAlpha = E.inOutSine(black);
          g.fillStyle = '#000';
          g.fillRect(0, 0, W, H);
          g.globalAlpha = 1;
        }
      },
    };
  }

  // ---- credits music: a tender 72 BPM piece (piano, music box, slow strings), synthesized on the live
  // AudioContext just ahead of time instead of being pre-rendered: 2 minutes of offline stereo audio
  // would hold ~40 MB in memory on a phone.
  const CREDITS_BPM = 72;
  const CREDITS_START = 2.0;
  function composeCredits(k) {
    const beat = 60 / CREDITS_BPM;
    const bar = beat * 4;
    const CH = {
      G: { tones: [55, 59, 62], bass: 43 },
      A: { tones: [57, 61, 64], bass: 45 },
      Fm: { tones: [57, 61, 66], bass: 42 },
      Bm: { tones: [59, 62, 66], bass: 47 },
      D: { tones: [57, 62, 66], bass: 38 },
      Em: { tones: [55, 59, 64], bass: 40 },
    };
    const P1 = ['G', 'A', 'Fm', 'Bm'];
    const P2 = ['G', 'A', 'D', 'D'];
    const P3 = ['Em', 'Fm', 'G', 'A'];
    const P4 = ['G', 'A', 'Bm', 'D'];
    const M1 = [[71, 2], [69, 1], [71, 1], [73, 3], [76, 1], [78, 2], [76, 1], [73, 1], [74, 3], [73, 0.5], [71, 0.5]];
    const M2 = [[71, 1], [74, 1], [79, 1.5], [78, 0.5], [76, 2], [69, 1], [73, 1], [74, 3], [69, 1], [66, 2], [69, 2]];
    const M3 = [[67, 1], [71, 1], [76, 2], [69, 1], [73, 1], [78, 2], [79, 1.5], [78, 0.5], [76, 1], [74, 1], [76, 3], [73, 1]];
    const M4 = [[74, 2], [76, 1], [78, 1], [79, 2], [78, 1], [76, 1], [74, 2], [73, 1], [71, 1], [74, 4]];
    // section: [progression, melody, flags]
    const plan = [
      [P1, null, { box: true }],
      [P1, M1, { piano: true }],
      [P2, M2, { piano: true }],
      [P3, M3, { piano: true, strings: true, low: true }],
      [P4, M4, { piano: true, strings: true, low: true }],
      [P1, M1, { piano: true, strings: true, high: true, bass: true }],
      [P2, M2, { piano: true, strings: true, high: true, bass: true }],
      [P1, M4, { piano: true, soft: true }],
      [P2, null, { box: true, end: true }],
    ];
    const piano = (t, n, gain = 0.06, dur = 2.4, pan = 0) => {
      const f = NOTE(n);
      k.tone({ t, dur, f0: f, type: 'triangle', gain, a: 0.004, pan, wet: 0.42, lp: 2600 });
      k.tone({ t, dur: dur * 0.55, f0: f * 2, type: 'sine', gain: gain * 0.32, a: 0.003, pan, wet: 0.42 });
      k.tone({ t, dur: dur * 0.25, f0: f * 3, type: 'sine', gain: gain * 0.1, a: 0.002, pan, wet: 0.42 });
    };
    let t = CREDITS_START;
    plan.forEach(([prog, mel, fl], si) => {
      const s0 = t;
      prog.forEach((name, bi) => {
        const c = CH[name];
        const b0 = s0 + bi * bar;
        const lastBar = fl.end && bi === prog.length - 1;
        if (fl.strings) {
          const tones = c.tones.map((n) => n + (fl.high ? 12 : 0));
          k.pad({ t0: b0 - 0.05, t1: b0 + bar + 0.6, freqs: tones.map(NOTE), gain: fl.high ? 0.022 : 0.018, cutoff: fl.high ? 1500 : 1100, type: 'sawtooth', attack: 1.2, release: 1.0, wet: 0.6 });
        } else if (!fl.end || bi < 2) {
          k.pad({ t0: b0 - 0.05, t1: b0 + bar + 0.5, freqs: c.tones.map(NOTE), gain: 0.01, cutoff: 800, type: 'triangle', attack: 1.4, release: 1.2, wet: 0.7 });
        }
        if (fl.piano) {
          const vel = fl.soft ? 0.032 : 0.042;
          piano(b0, c.bass + (fl.bass ? 0 : 12), vel * 1.25, bar * 0.95, -0.15);
          if (fl.bass) piano(b0, c.bass, vel * 0.9, bar * 0.95, -0.2);
          const arp = [c.tones[0], c.tones[1], c.tones[2], c.tones[1] + 12, c.tones[0] + 12, c.tones[2], c.tones[1], c.tones[2]];
          arp.forEach((n, i) => piano(b0 + i * beat / 2, n, vel * (i % 2 ? 0.6 : 0.8), 1.6, 0.12));
        }
        if (fl.box) {
          const arp = [c.tones[0] + 24, c.tones[1] + 24, c.tones[2] + 24, c.tones[1] + 24];
          arp.forEach((n, i) => {
            if (lastBar && i > 0) return;
            k.bell(b0 + i * beat, NOTE(n - 12), lastBar ? 0.05 : 0.03, i % 2 ? 0.3 : -0.3, lastBar ? 4.5 : 1.8);
          });
          if (lastBar) piano(b0, c.bass + 12, 0.05, 5.5, 0);
        }
      });
      if (mel) {
        let mt = s0;
        mel.forEach(([n, beats]) => {
          const shift = fl.high ? 12 : 0;
          if (fl.low) piano(mt, n, 0.055, beats * beat + 0.8, 0.05);
          else k.bell(mt, NOTE(n + shift), fl.high ? 0.05 : 0.045, 0.05, beats * beat + 1.0);
          if (fl.high) piano(mt, n, 0.035, beats * beat + 0.6, -0.05);
          mt += beats * beat;
        });
      }
      if (si === 5) k.noise({ t: s0 - 1.2, dur: 1.3, type: 'highpass', f0: 5000, gain: 0.02, rise: true, wet: 0.7 });
      t = s0 + prog.length * bar;
    });
    return t + 4;
  }

  /** Starts the credits music at offsetSec into the piece; returns { stop(fade) }. */
  function startCreditsMusic(audioCtx, offsetSec, fileBuffer = null, volume = 0.9) {
    if (!audioCtx) return { stop() {} };
    if (fileBuffer) {
      try {
        const s = audioCtx.createBufferSource();
        s.buffer = fileBuffer;
        const gn = audioCtx.createGain();
        gn.gain.value = volume;
        s.connect(gn);
        gn.connect(audioCtx.destination);
        if (offsetSec < fileBuffer.duration - 0.05) s.start(audioCtx.currentTime + 0.03, offsetSec);
        return {
          stop(fade = 0.3) {
            try {
              const tt = audioCtx.currentTime;
              gn.gain.setValueAtTime(gn.gain.value, tt);
              gn.gain.linearRampToValueAtTime(0.0001, tt + fade);
              s.stop(tt + fade + 0.05);
            } catch {}
          },
        };
      } catch {
        return { stop() {} };
      }
    }
    const kit = makeKit(audioCtx, 7202);
    kit.master.gain.value = 0.74 * volume;
    const base = audioCtx.currentTime + 0.08 - offsetSec;
    // The kit records absolute times: shift every sound by base, and drop what has already ended.
    const shifted = Object.create(kit);
    for (const fn of ['tone', 'noise', 'bell', 'pad']) {
      shifted[fn] = (arg, ...rest) => {
        if (fn === 'bell') return kit.bell(arg + base, ...rest);
        if (fn === 'pad') return kit.pad({ ...arg, t0: arg.t0 + base, t1: arg.t1 + base });
        return kit[fn]({ ...arg, t: arg.t + base });
      };
    }
    composeCredits(shifted);
    const queue = kit.queue.filter((ev) => ev.end > audioCtx.currentTime + 0.02).sort((a, b) => a.t - b.t);
    let qi = 0;
    const live = [];
    let stopped = false;
    const pump = () => {
      if (stopped) return;
      const now = audioCtx.currentTime;
      while (qi < queue.length && queue[qi].t < now + 1.2) {
        const ev = queue[qi];
        qi += 1;
        try {
          live.push({ end: ev.end, nodes: ev.build() || [] });
        } catch {}
      }
      for (let i = live.length - 1; i >= 0; i -= 1) {
        if (live[i].end < now - 0.2) {
          for (const n of live[i].nodes) {
            try { n.disconnect(); } catch {}
          }
          live.splice(i, 1);
        }
      }
    };
    pump();
    const timer = window.setInterval(pump, 250);
    return {
      stop(fade = 0.4) {
        if (stopped) return;
        stopped = true;
        window.clearInterval(timer);
        try {
          const tt = audioCtx.currentTime;
          kit.master.gain.cancelScheduledValues(tt);
          kit.master.gain.setValueAtTime(kit.master.gain.value, tt);
          kit.master.gain.linearRampToValueAtTime(0.0001, tt + fade);
        } catch {}
        window.setTimeout(() => {
          for (const l of live) for (const n of l.nodes) {
            try { n.disconnect(); } catch {}
          }
          try { kit.output.disconnect(); } catch {}
        }, (fade + 0.3) * 1000);
      },
    };
  }

  const FACTORIES = { failed: createFailedScene, unlock: createUnlockScene, credits: createCreditsScene };

  // =====================================================================================
  // AUDIO — synthesized score, rendered once per kind with OfflineAudioContext
  // =====================================================================================
  function makeKit(ac, seed) {
    const R = rng(seed);
    const sr = ac.sampleRate;
    const noiseBuf = ac.createBuffer(2, Math.floor(sr * 3), sr);
    for (let ch = 0; ch < 2; ch += 1) {
      const d = noiseBuf.getChannelData(ch);
      for (let i = 0; i < d.length; i += 1) d[i] = R() * 2 - 1;
    }
    // reverb IR
    const irLen = Math.floor(sr * 2.6);
    const ir = ac.createBuffer(2, irLen, sr);
    for (let ch = 0; ch < 2; ch += 1) {
      const d = ir.getChannelData(ch);
      for (let i = 0; i < irLen; i += 1) d[i] = (R() * 2 - 1) * Math.pow(1 - i / irLen, 2.6);
    }
    const comp = ac.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.knee.value = 8;
    comp.ratio.value = 4;
    comp.attack.value = 0.004;
    comp.release.value = 0.25;
    const master = ac.createGain();
    master.gain.value = 0.74;
    master.connect(comp);
    comp.connect(ac.destination);
    const verb = ac.createConvolver();
    verb.buffer = ir;
    const verbOut = ac.createGain();
    verbOut.gain.value = 0.32;
    verb.connect(verbOut);
    verbOut.connect(master);
    const shaperCurve = new Float32Array(1024);
    for (let i = 0; i < 1024; i += 1) {
      const x = (i / 1023) * 2 - 1;
      shaperCurve[i] = Math.tanh(x * 3.2);
    }

    // Shared output buses (pan quantized to 0.1, reverb send to 0.05). One gain→panner→send chain per
    // sound made the graph ~3x larger and the 21s unlock score took ~3s to render; buses cut that down.
    const buses = new Map();
    const out = (pan = 0, wet = 0.25) => {
      const pq = Math.round(clamp(pan, -1, 1) * 10) / 10;
      const wq = Math.round(clamp(wet, 0, 1) * 20) / 20;
      const key = `${pq}|${wq}`;
      let bus = buses.get(key);
      if (bus) return bus;
      bus = ac.createGain();
      let node = bus;
      if (pq && typeof ac.createStereoPanner === 'function') {
        const p = ac.createStereoPanner();
        p.pan.value = pq;
        bus.connect(p);
        node = p;
      }
      node.connect(master);
      if (wq > 0) {
        const s = ac.createGain();
        s.gain.value = wq;
        node.connect(s);
        s.connect(verb);
      }
      buses.set(key, bus);
      return bus;
    };
    const env = (param, t, a, peak, d, endVal = 0.0001) => {
      param.setValueAtTime(0.0001, t);
      param.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + Math.max(0.002, a));
      param.exponentialRampToValueAtTime(Math.max(0.0001, endVal), t + Math.max(0.002, a) + Math.max(0.01, d));
    };
    // Every sound is recorded as { t, end, build } and its nodes are created just in time (see schedule()).
    // Randomness is drawn at record time so the result is identical with or without suspend().
    const queue = [];
    const defer = (t, end, build) => queue.push({ t, end, build });

    const tone = ({ t, dur, f0, f1 = f0, type = 'sine', gain = 0.2, a = 0.005, pan = 0, wet = 0.25, curve = 'exp', detune = 0, lp = 0 }) => {
      defer(t, t + dur + 0.1, () => {
        const o = ac.createOscillator();
        o.type = type;
        o.detune.value = detune;
        o.frequency.setValueAtTime(f0, t);
        if (f1 !== f0) {
          if (curve === 'exp') o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
          else o.frequency.linearRampToValueAtTime(f1, t + dur);
        }
        const g = ac.createGain();
        env(g.gain, t, a, gain, dur - a);
        let node = o;
        let f = null;
        if (lp) {
          f = ac.createBiquadFilter();
          f.type = 'lowpass';
          f.frequency.value = lp;
          o.connect(f);
          node = f;
        }
        node.connect(g);
        g.connect(out(pan, wet));
        o.start(t);
        o.stop(t + dur + 0.05);
        return f ? [o, f, g] : [o, g];
      });
    };
    const noise = ({ t, dur, type = 'lowpass', f0 = 1000, f1 = f0, q = 0.8, gain = 0.2, a = 0.005, pan = 0, wet = 0.25, rise = false }) => {
      const offset = R() * 2.5;
      defer(t, t + dur + 0.1, () => {
        const s = ac.createBufferSource();
        s.buffer = noiseBuf;
        s.loop = true;
        const f = ac.createBiquadFilter();
        f.type = type;
        f.Q.value = q;
        f.frequency.setValueAtTime(f0, t);
        if (f1 !== f0) f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
        const g = ac.createGain();
        if (rise) {
          g.gain.setValueAtTime(0.0001, t);
          g.gain.exponentialRampToValueAtTime(gain, t + dur);
          g.gain.setValueAtTime(0.0001, t + dur + 0.01);
        } else {
          env(g.gain, t, a, gain, dur - a);
        }
        s.connect(f);
        f.connect(g);
        g.connect(out(pan, wet));
        s.start(t, offset);
        s.stop(t + dur + 0.05);
        return [s, f, g];
      });
    };
    const kick = (t, gain = 0.6) => {
      tone({ t, dur: 0.38, f0: 150, f1: 42, gain, a: 0.002, wet: 0.05 });
      noise({ t, dur: 0.03, type: 'highpass', f0: 2500, gain: gain * 0.25, wet: 0 });
    };
    const thump = (t, gain = 0.5) => {
      tone({ t, dur: 0.26, f0: 82, f1: 44, gain, a: 0.004, wet: 0.15 });
      noise({ t, dur: 0.12, type: 'lowpass', f0: 300, gain: gain * 0.35, wet: 0.1 });
    };
    const boom = (t, gain = 0.9, len = 1.8) => {
      defer(t, t + len + 0.2, () => {
        const o = ac.createOscillator();
        o.type = 'sine';
        o.frequency.setValueAtTime(96, t);
        o.frequency.exponentialRampToValueAtTime(26, t + len);
        const sh = ac.createWaveShaper();
        sh.curve = shaperCurve;
        const g = ac.createGain();
        env(g.gain, t, 0.004, gain, len);
        o.connect(sh);
        sh.connect(g);
        g.connect(out(0, 0.3));
        o.start(t);
        o.stop(t + len + 0.1);
        return [o, sh, g];
      });
      noise({ t, dur: 0.9, type: 'lowpass', f0: 1800, f1: 120, gain: gain * 0.5, wet: 0.4 });
    };
    const clang = (t, base = 400, gain = 0.18) => {
      for (const [m, dk] of [[0.56, 2.2], [0.92, 1.9], [1.19, 1.6], [1.71, 1.3], [2.0, 1.1], [2.74, 0.9], [3.76, 0.7]]) {
        tone({ t, dur: dk, f0: base * m, gain: gain / Math.sqrt(m), a: 0.002, wet: 0.6 });
      }
      noise({ t, dur: 0.08, type: 'bandpass', f0: 3200, q: 2, gain: gain * 0.9, wet: 0.3 });
    };
    const bell = (t, f, gain = 0.08, pan = 0, dur = 1.6) => {
      tone({ t, dur, f0: f, gain, a: 0.003, pan, wet: 0.45 });
      tone({ t, dur: dur * 0.6, f0: f * 2.76, gain: gain * 0.35, a: 0.003, pan, wet: 0.45 });
      tone({ t, dur: dur * 0.35, f0: f * 5.4, gain: gain * 0.15, a: 0.002, pan, wet: 0.45 });
    };
    const beep = (t, f, dur = 0.12, gain = 0.06, type = 'square', pan = 0) => {
      defer(t, t + dur + 0.1, () => {
        const o = ac.createOscillator();
        o.type = type;
        o.frequency.value = f;
        const g = ac.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(gain, t + 0.004);
        g.gain.setValueAtTime(gain, t + dur - 0.01);
        g.gain.linearRampToValueAtTime(0.0001, t + dur);
        o.connect(g);
        g.connect(out(pan, 0.15));
        o.start(t);
        o.stop(t + dur + 0.02);
        return [o, g];
      });
    };
    const glitch = (t, dur, gain = 0.07) => {
      const n = Math.ceil(dur / 0.022);
      const freqs = Array.from({ length: n }, () => 80 + R() * 2400);
      const gates = Array.from({ length: n }, () => R() > 0.3);
      const pan = (R() - 0.5) * 0.8;
      defer(t, t + dur + 0.1, () => {
        const o = ac.createOscillator();
        o.type = 'square';
        freqs.forEach((fr, i) => o.frequency.setValueAtTime(fr, t + i * 0.022));
        const g = ac.createGain();
        g.gain.setValueAtTime(0.0001, t);
        gates.forEach((on, i) => g.gain.setValueAtTime(on ? gain : 0.0001, t + i * 0.022));
        g.gain.setValueAtTime(0.0001, t + dur);
        o.connect(g);
        g.connect(out(pan, 0.05));
        o.start(t);
        o.stop(t + dur + 0.02);
        return [o, g];
      });
      noise({ t, dur, type: 'bandpass', f0: 1800, q: 0.7, gain: gain * 0.8, wet: 0.05, pan: (R() - 0.5) * 0.8 });
    };
    const glass = (t, dur = 0.9, gain = 0.12, grains = 70) => {
      for (let i = 0; i < grains; i += 1) {
        const tt = t + Math.pow(R(), 1.8) * dur;
        noise({ t: tt, dur: 0.02 + R() * 0.07, type: 'bandpass', f0: 2200 + R() * 7000, q: 6 + R() * 10, gain: gain * (0.4 + R()), pan: (R() - 0.5) * 1.6, wet: 0.35 });
        if (R() > 0.6) tone({ t: tt, dur: 0.12 + R() * 0.3, f0: 3000 + R() * 5000, gain: gain * 0.18, pan: (R() - 0.5) * 1.4, wet: 0.5 });
      }
    };
    const pad = ({ t0, t1, freqs, gain = 0.05, cutoff = 1400, type = 'sawtooth', attack = 1.0, release = 1.0, pan = 0.35, wet = 0.45 }) => {
      defer(t0, t1 + 0.15, () => {
        const nodes = [];
        const f = ac.createBiquadFilter();
        f.type = 'lowpass';
        f.frequency.value = cutoff;
        f.Q.value = 0.6;
        const g = ac.createGain();
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.linearRampToValueAtTime(gain, t0 + attack);
        g.gain.setValueAtTime(gain, Math.max(t0 + attack, t1 - release));
        g.gain.linearRampToValueAtTime(0.0001, t1);
        f.connect(g);
        g.connect(out(0, wet));
        nodes.push(f, g);
        freqs.forEach((fr, i) => {
          for (const det of [-9, 8]) {
            const o = ac.createOscillator();
            o.type = type;
            o.frequency.value = fr;
            o.detune.value = det + (i % 2 ? 3 : -3);
            let node = o;
            if (typeof ac.createStereoPanner === 'function') {
              const p = ac.createStereoPanner();
              p.pan.value = det < 0 ? -pan : pan;
              o.connect(p);
              node = p;
              nodes.push(p);
            }
            node.connect(f);
            o.start(t0);
            o.stop(t1 + 0.05);
            nodes.push(o);
          }
        });
        return nodes;
      });
    };

    // Build nodes ~0.5s ahead of their start via OfflineAudioContext.suspend() and disconnect them once
    // they are done, so only a few dozen nodes are alive at any moment instead of ~1500 for the whole
    // render. Without suspend() (old WebKit) everything is built up front: same output, just slower.
    const schedule = (useSuspend) => {
      queue.sort((x, y) => x.t - y.t);
      if (!useSuspend) {
        for (const ev of queue) ev.build();
        return;
      }
      const total = ac.length / sr;
      const STEP = 0.5;
      let qi = 0;
      const live = [];
      const pump = (now) => {
        while (qi < queue.length && queue[qi].t < now + STEP + 0.02) {
          const ev = queue[qi];
          qi += 1;
          live.push({ end: ev.end, nodes: ev.build() || [] });
        }
        for (let i = live.length - 1; i >= 0; i -= 1) {
          if (live[i].end < now) {
            for (const n of live[i].nodes) {
              try { n.disconnect(); } catch {}
            }
            live.splice(i, 1);
          }
        }
      };
      pump(0);
      for (let w = STEP; w < total - 0.01; w += STEP) {
        const at = w;
        ac.suspend(at).then(() => {
          pump(at);
          return ac.resume();
        }).catch(() => {});
      }
    };
    return { R, tone, noise, kick, thump, boom, clang, bell, beep, glitch, glass, pad, master, schedule, queue, output: comp };
  }

  const NOTE = (n) => 440 * Math.pow(2, (n - 69) / 12);

  function scoreFailed(ac) {
    const k = makeKit(ac, 404);
    // crash
    k.glitch(0.0, 0.16, 0.09);
    k.noise({ t: 0, dur: 0.22, type: 'highpass', f0: 1200, gain: 0.16, wet: 0.1 });
    // BSOD hum + printer ticks
    k.pad({ t0: 0.05, t1: 2.6, freqs: [55, 110], gain: 0.05, cutoff: 260, type: 'sawtooth', attack: 0.15, release: 0.3, wet: 0.1 });
    k.noise({ t: 0.05, dur: 2.5, type: 'lowpass', f0: 500, gain: 0.025, a: 0.1, wet: 0 });
    for (let i = 0; i < 26; i += 1) {
      const tt = 0.06 + i * 0.054;
      k.noise({ t: tt, dur: 0.012, type: 'highpass', f0: 4000, gain: 0.05, wet: 0, pan: (k.R() - 0.5) * 0.6 });
    }
    // life drain whir
    k.tone({ t: 0.55, dur: 0.9, f0: 900, f1: 180, type: 'triangle', gain: 0.04, wet: 0.1 });
    // countdown 3 2 1 0
    k.beep(1.5, 988, 0.09, 0.05);
    k.beep(1.75, 988, 0.09, 0.05);
    k.beep(2.0, 988, 0.09, 0.05);
    k.beep(2.25, 660, 0.22, 0.06);
    k.beep(2.25, 494, 0.22, 0.05);
    // doors rush in
    k.noise({ t: 2.25, dur: 0.3, type: 'bandpass', f0: 300, f1: 2400, q: 0.9, gain: 0.22, rise: true, wet: 0.1 });
    k.glitch(2.08, 0.14, 0.05);
    // SLAM
    k.boom(2.55, 0.95, 1.6);
    k.clang(2.55, 330, 0.2);
    k.noise({ t: 2.55, dur: 0.5, type: 'lowpass', f0: 4000, f1: 300, gain: 0.35, wet: 0.5 });
    k.tone({ t: 2.62, dur: 0.12, f0: 70, f1: 50, gain: 0.3, wet: 0.2 }); // rebound knock
    // FAILED: cold shimmering chord (D minor add9), glassy ting
    k.pad({ t0: 3.3, t1: 8.4, freqs: [NOTE(50), NOTE(57), NOTE(62), NOTE(65), NOTE(64 + 12)], gain: 0.028, cutoff: 1800, type: 'triangle', attack: 1.0, release: 1.4, wet: 0.7 });
    k.bell(3.45, NOTE(86), 0.06, -0.3, 2.4);
    k.bell(3.75, NOTE(81), 0.045, 0.3, 2.4);
    k.bell(4.1, NOTE(77), 0.04, 0, 2.8);
    k.noise({ t: 3.4, dur: 1.4, type: 'highpass', f0: 6000, gain: 0.03, a: 0.3, wet: 0.6 });
    return k;
  }

  function scoreUnlock(ac) {
    const k = makeKit(ac, 1150);
    // 0 - 14.2s: pure SFX only (heartbeat, cracks, ticks, whooshes, anomaly alarms/countdown) — no melody/music!
    // ---- A: sealed card (0 - 2.6) ----
    k.noise({ t: 0, dur: 2.5, type: 'lowpass', f0: 320, gain: 0.02, a: 0.8, wet: 0.15 });
    k.thump(0.72, 0.58);
    k.thump(0.94, 0.40);
    k.thump(1.6, 0.62);
    k.thump(1.82, 0.44);
    for (const tt of [1.99, 2.07, 2.12, 2.18, 2.21]) {
      k.noise({ t: tt, dur: 0.015, type: 'highpass', f0: 5000, gain: 0.13, wet: 0.25, pan: (k.R() - 0.5) });
      k.tone({ t: tt, dur: 0.06, f0: 3200 + k.R() * 2400, gain: 0.025, wet: 0.35 });
    }
    k.noise({ t: 2.22, dur: 0.85, type: 'highpass', f0: 5200, gain: 0.075, a: 0.01, wet: 0.55 });

    // ---- B: 真白なセカイ (2.4 - 6.9) — counter ticks + air shimmer only ----
    let tt = 2.85;
    while (tt < 5.55) {
      const p = (tt - 2.8) / 2.8;
      const gap = p < 0.75 ? lerp(0.13, 0.03, p / 0.75) : lerp(0.03, 0.16, (p - 0.75) / 0.25);
      k.noise({ t: tt, dur: 0.01, type: 'bandpass', f0: 3600, q: 3, gain: 0.055, wet: 0.05 });
      tt += gap;
    }
    k.noise({ t: 5.6, dur: 1.1, type: 'highpass', f0: 6800, gain: 0.045, a: 0.01, wet: 0.65 });
    k.noise({ t: 5.75, dur: 0.6, type: 'bandpass', f0: 600, f1: 2600, q: 0.8, gain: 0.05, rise: true, wet: 0.3 });

    // ---- C: warp through the memory film (6.9 - 10.6) — wind & quote whooshes only ----
    k.noise({ t: 6.9, dur: 3.7, type: 'bandpass', f0: 350, f1: 6800, q: 0.9, gain: 0.17, rise: true, wet: 0.2 });
    CONTENT.quotes.forEach((q, i) => {
      const passT = 6.95 + i * 0.3 + 0.85;
      const pan = [-0.7, 0.7, -0.5, 0.5][i % 4];
      k.noise({ t: passT, dur: 0.32, type: 'bandpass', f0: 400, f1: 3200, q: 1.2, gain: 0.085, pan, wet: 0.15 });
    });

    // ---- D: anomaly (10.6 - 14.2) — glitch, WARNING alarm, 3-2-1 countdown & glass stress ----
    k.glitch(10.6, 0.32, 0.11);
    k.noise({ t: 10.6, dur: 0.25, type: 'highpass', f0: 900, gain: 0.2, wet: 0.1 });
    for (let at = 11.0; at < 13.4; at += 0.25) {
      const hi = Math.round((at - 11.0) / 0.25) % 2 === 0;
      k.beep(at, hi ? 880 : 660, 0.2, 0.032, 'square');
    }
    for (const gt of [11.3, 11.72, 12.3, 12.88, 13.5, 13.78]) k.glitch(gt, 0.09 + k.R() * 0.08, 0.06);
    for (const [ct, f] of [[12.0, 1180], [12.6, 1180], [13.2, 1580]]) {
      k.beep(ct, f, 0.14, 0.065, 'square');
      k.thump(ct, 0.58);
    }
    for (let i = 0; i < 40; i += 1) {
      const ct = 13.2 + Math.pow(k.R(), 0.6) * 1.0;
      k.noise({ t: ct, dur: 0.015 + k.R() * 0.03, type: 'highpass', f0: 2000 + k.R() * 4000, gain: 0.075, pan: (k.R() - 0.5) * 1.4, wet: 0.2 });
    }
    k.noise({ t: 13.4, dur: 0.8, type: 'highpass', f0: 3000, f1: 9000, gain: 0.22, rise: true, wet: 0.3 });

    // ---- pressure (0 - 14.2): a sub-bass drone that keeps tightening, a heartbeat that never stops and
    // speeds up, a dissonant low cluster under the anomaly, heavier countdown hits, then total silence ----
    k.pad({ t0: 0.25, t1: UNLOCK_SILENCE[0], freqs: [36.71, 55.0], gain: 0.06, cutoff: 150, type: 'sawtooth', attack: 7.5, release: 0.04, wet: 0.08 });
    k.pad({ t0: 6.9, t1: UNLOCK_SILENCE[0], freqs: [41.2, 43.65], gain: 0.05, cutoff: 220, type: 'sawtooth', attack: 3.0, release: 0.04, wet: 0.1 });
    k.pad({ t0: 10.6, t1: UNLOCK_SILENCE[0], freqs: [55.0, 58.27, 82.41], gain: 0.045, cutoff: 420, type: 'sawtooth', attack: 2.4, release: 0.04, wet: 0.12 });
    for (const b of unlockHeartbeats()) {
      if (b.t < 2.4 || b.t >= UNLOCK_SILENCE[0] - 0.05) continue; // the sealed card keeps its own thumps
      k.tone({ t: b.t, dur: b.main ? 0.34 : 0.24, f0: b.main ? 64 : 58, f1: 36, gain: b.g * (b.main ? 0.75 : 0.55), a: 0.003, wet: 0.04 });
      if (b.main) k.thump(b.t, b.g * 0.55);
    }
    for (const ct of [12.0, 12.6, 13.2]) k.boom(ct, 0.42, 0.7);
    k.master.gain.setValueAtTime(0.74, UNLOCK_SILENCE[0] - 0.02);
    k.master.gain.linearRampToValueAtTime(0.0001, UNLOCK_SILENCE[0] + 0.03);
    k.master.gain.setValueAtTime(0.0001, UNLOCK_SILENCE[1] - 0.02);
    k.master.gain.linearRampToValueAtTime(0.74, 14.2);

    // ---- E: shatter + reveal (14.2 - 19.6) — impact SFX underneath the real YOUNITHM climax preview ----
    k.glass(14.2, 0.95, 0.12, 80);
    k.boom(14.2, 0.72, 1.35);
    k.clang(14.2, 290, 0.10);
    k.thump(15.55, 0.45);
    k.noise({ t: 19.2, dur: 1.4, type: 'highpass', f0: 4200, gain: 0.14, a: 0.002, wet: 0.5 });
    return k;
  }

  const SCORES = { failed: scoreFailed, unlock: scoreUnlock };

  function renderAudio(kind, sampleRate = 44100) {
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OAC || !SCORES[kind]) return Promise.resolve(null);
    try {
      const len = Math.ceil(AUDIO_DUR[kind] * sampleRate);
      const ac = new OAC(2, len, sampleRate);
      const kit = SCORES[kind](ac);
      // suspend(time) is only trusted on the standard (unprefixed) OfflineAudioContext.
      kit.schedule(Boolean(window.OfflineAudioContext && ac instanceof window.OfflineAudioContext && typeof ac.suspend === 'function'));
      return new Promise((resolve) => {
        let settled = false;
        const done = (buf) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(guard);
          resolve(buf || null);
        };
        // Never let a stuck render hold the cutscene hostage: it just plays silent.
        const guard = window.setTimeout(() => done(null), 15000);
        ac.oncomplete = (e) => done(e.renderedBuffer);
        const p = ac.startRendering();
        if (p && typeof p.then === 'function') p.then(done, () => done(null));
      });
    } catch {
      return Promise.resolve(null);
    }
  }

  const audioCache = new Map();
  function prepare(kind) {
    if (!audioCache.has(kind)) {
      const p = renderAudio(kind).catch(() => null);
      audioCache.set(kind, p);
      p.then((buf) => {
        if (!buf) audioCache.delete(kind);
      });
    }
    void loadAssets();
    return audioCache.get(kind);
  }

  function loadPreviewAudioOnce(url, audioCtx) {
    if (!url || !audioCtx) return Promise.resolve(null);
    return fetch(url)
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .then((ab) => (ab ? new Promise((resolve) => {
        const done = (buf) => resolve(buf || null);
        try {
          const ret = audioCtx.decodeAudioData(ab, done, () => done(null));
          if (ret && typeof ret.then === 'function') ret.then(done, () => done(null));
        } catch {
          done(null);
        }
      }) : null))
      .catch(() => null);
  }

  // =====================================================================================
  // PLAYER
  // =====================================================================================
  function play(kind, { canvas, audioCtx = null, playerName = '', skippable = false, previewBuffer = null, onDone = null } = {}) {
    const factory = FACTORIES[kind];
    const noop = { abort() {} };
    if (!factory || !canvas) {
      onDone?.();
      return noop;
    }
    const g = canvas.getContext('2d', { alpha: false });
    if (!g) {
      onDone?.();
      return noop;
    }
    const opts = { playerName };
    let scene = null;
    let W = 0;
    let H = 0;
    const fit = () => {
      const rect = canvas.getBoundingClientRect();
      const cssW = Math.max(1, rect.width || window.innerWidth || 1280);
      const cssH = Math.max(1, rect.height || window.innerHeight || 720);
      let dpr = Math.min(window.devicePixelRatio || 1, 2);
      const maxPx = 2.6e6; // keeps 120Hz iPad Pro under budget; visually identical at cutscene motion
      if (cssW * cssH * dpr * dpr > maxPx) dpr = Math.sqrt(maxPx / (cssW * cssH));
      const w = Math.max(1, Math.round(cssW * dpr));
      const h = Math.max(1, Math.round(cssH * dpr));
      if (!scene || w !== W || h !== H) {
        W = w;
        H = h;
        canvas.width = w;
        canvas.height = h;
        opts.dpr = dpr;
        scene = factory(W, H, opts);
      }
    };
    fit();
    void loadAssets();

    const duration = scene.duration;
    let acc = 0;
    let segStart = performance.now();
    let speedScale = 1;
    let holdingSpeedup = false;
    let holdTimer = 0;
    let holdPointerId = null;
    let holdDownAt = 0;
    let holdActivated = false;
    let paused = false;
    let finished = false;
    let raf = 0;
    let lastFrameAt = performance.now();
    let skipFrom = -1;
    let src = null;
    let srcGain = null;
    let audioBuf = null;
    let previewSrc = null;
    let previewGain = null;
    let previewStartAtCtx = 0;
    let previewBuf = null;
    let creditsMusic = null;
    let creditsFileBuf = null;
    const creditsCfg = kind === 'credits' ? creditsConfig() : null;
    const commitClock = () => {
      if (paused) return acc;
      const p = performance.now();
      acc += ((p - segStart) / 1000) * speedScale;
      segStart = p;
      return acc;
    };
    const setSpeedScale = (nextScale) => {
      if (speedScale === nextScale) return;
      commitClock();
      speedScale = nextScale;
    };
    const now = () => (paused ? acc : acc + ((performance.now() - segStart) / 1000) * speedScale);

    const stopPreview = (fade = 0.08) => {
      if (!previewSrc || !audioCtx) return;
      const s = previewSrc;
      const gn = previewGain;
      const schedStart = previewStartAtCtx;
      previewSrc = null;
      previewGain = null;
      previewStartAtCtx = 0;
      try {
        const tt = audioCtx.currentTime;
        gn.gain.cancelScheduledValues(0);
        if (tt < schedStart - 0.01) {
          gn.gain.setValueAtTime(0.0001, tt);
          try { gn.disconnect(); } catch {}
          s.stop();
        } else {
          gn.gain.setValueAtTime(Math.max(0.0001, gn.gain.value), tt);
          gn.gain.linearRampToValueAtTime(0.0001, tt + fade);
          s.stop(tt + fade + 0.03);
        }
      } catch {
        try { gn.disconnect(); } catch {}
        try { s.stop(); } catch {}
      }
    };
    const startPreview = () => {
      if (kind !== 'unlock' || !audioCtx || !previewBuf || finished || paused || skipFrom >= 0) return;
      stopPreview(0.02);
      const go = () => {
        if (finished || paused || previewSrc) return;
        const tCur = now();
        const revealAt = CONTENT.bossRevealAt ?? 14.2;
        const fadeOutAt = CONTENT.bossPreviewFadeOutAt ?? 19.15;
        const endAt = duration;
        if (tCur >= endAt - 0.06) return;
        const baseOff = Math.min(CONTENT.bossPreviewSec ?? 123.5, Math.max(0, previewBuf.duration - 6));
        const delay = Math.max(0, revealAt - tCur);
        const elapsedInReveal = Math.max(0, tCur - revealAt);
        const startOff = baseOff + elapsedInReveal;
        const playDur = Math.max(0.05, endAt - Math.max(tCur, revealAt) + 0.08);
        if (startOff >= previewBuf.duration - 0.05) return;
        try {
          const s = audioCtx.createBufferSource();
          s.buffer = previewBuf;
          const gn = audioCtx.createGain();
          const tStart = audioCtx.currentTime + delay + 0.02;
          const tFadeOut = audioCtx.currentTime + Math.max(delay + 0.2, fadeOutAt - tCur) + 0.02;
          const tEnd = audioCtx.currentTime + Math.max(delay + 0.3, endAt - tCur) + 0.05;
          gn.gain.setValueAtTime(0.0001, tStart);
          gn.gain.linearRampToValueAtTime(0.88, tStart + 0.18);
          if (tFadeOut > tStart + 0.22) {
            gn.gain.setValueAtTime(0.88, tFadeOut);
            gn.gain.linearRampToValueAtTime(0.0001, tEnd);
          }
          s.connect(gn);
          gn.connect(audioCtx.destination);
          s.start(tStart, startOff, Math.min(playDur, previewBuf.duration - startOff));
          previewSrc = s;
          previewGain = gn;
          previewStartAtCtx = tStart;
        } catch {}
      };
      if (audioCtx.state !== 'running') {
        audioCtx.resume().then(go, () => {});
      } else {
        go();
      }
    };

    const stopAudio = (fade = 0.06) => {
      stopPreview(fade);
      if (creditsMusic) {
        creditsMusic.stop(Math.max(fade, 0.12));
        creditsMusic = null;
      }
      if (!src || !audioCtx) return;
      const s = src;
      const gn = srcGain;
      src = null;
      srcGain = null;
      try {
        const tt = audioCtx.currentTime;
        gn.gain.cancelScheduledValues(tt);
        gn.gain.setValueAtTime(gn.gain.value, tt);
        gn.gain.linearRampToValueAtTime(0.0001, tt + fade);
        s.stop(tt + fade + 0.02);
      } catch {
        try { s.stop(); } catch {}
      }
    };
    const startAudio = () => {
      if (!audioCtx || finished || paused || skipFrom >= 0) return;
      if (kind === 'credits') {
        if (creditsCfg.music && creditsCfg.music.src && !creditsFileBuf) return; // waiting for the file
        const goCredits = () => {
          if (finished || paused || skipFrom >= 0) return;
          if (creditsMusic) creditsMusic.stop(0.05);
          creditsMusic = startCreditsMusic(audioCtx, now(), creditsFileBuf, Number(creditsCfg.music?.volume) || 0.9);
        };
        if (audioCtx.state !== 'running') audioCtx.resume().then(goCredits, () => {});
        else goCredits();
        return;
      }
      if (previewBuf) startPreview();
      if (!audioBuf) return;
      if (src) {
        const s = src;
        const gn = srcGain;
        src = null;
        srcGain = null;
        try {
          const tt = audioCtx.currentTime;
          gn.gain.cancelScheduledValues(tt);
          gn.gain.setValueAtTime(gn.gain.value, tt);
          gn.gain.linearRampToValueAtTime(0.0001, tt + 0.02);
          s.stop(tt + 0.04);
        } catch {
          try { s.stop(); } catch {}
        }
      }
      const go = () => {
        if (finished || paused || src) return;
        const offset = now() + 0.03;
        if (offset >= audioBuf.duration - 0.05) return;
        try {
          const s = audioCtx.createBufferSource();
          s.buffer = audioBuf;
          const gn = audioCtx.createGain();
          gn.gain.value = 1;
          s.connect(gn);
          gn.connect(audioCtx.destination);
          s.start(audioCtx.currentTime + 0.03, offset);
          src = s;
          srcGain = gn;
        } catch {}
      };
      if (audioCtx.state !== 'running') {
        audioCtx.resume().then(go, () => {});
      } else {
        go();
      }
    };
    if (audioCtx && kind === 'credits') {
      if (creditsCfg.music && creditsCfg.music.src) {
        loadPreviewAudioOnce(creditsCfg.music.src, audioCtx).then((buf) => {
          if (finished) return;
          creditsFileBuf = buf;
          if (!buf) creditsCfg.music = { volume: creditsCfg.music.volume }; // file missing: synthesized piece
          startAudio();
        });
      } else {
        startAudio();
      }
    } else if (audioCtx) {
      prepare(kind).then((buf) => {
        audioBuf = buf;
        startAudio();
      });
      if (kind === 'unlock') {
        const resolvedPreview = previewBuffer
          ? Promise.resolve(previewBuffer)
          : loadPreviewAudioOnce(CONTENT.bossAudio, audioCtx);
        resolvedPreview.then((buf) => {
          if (!buf || finished) return;
          previewBuf = buf;
          startPreview();
        });
      }
    }

    const cleanup = () => {
      cancelAnimationFrame(raf);
      window.clearInterval(watchdog);
      window.clearTimeout(holdTimer);
      holdTimer = 0;
      document.removeEventListener('visibilitychange', onVis);
      canvas.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('blur', onPointerCancel);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('resize', fit);
    };
    const finish = (natural) => {
      if (finished) return;
      finished = true;
      cleanup();
      // Natural end lets the final SFX shimmer ring out; preview fades out cleanly in all cases.
      stopPreview(natural ? 0.12 : 0.18);
      if (!natural) stopAudio(0.18);
      else if (creditsMusic) stopAudio(1.2);
      if (natural !== null) onDone?.();
    };
    const frame = () => {
      if (finished || paused) return;
      raf = requestAnimationFrame(frame);
      lastFrameAt = performance.now();
      const t = now();
      if (skipFrom >= 0) {
        const k = clamp((t - skipFrom) / 0.28);
        if (k >= 1) {
          g.setTransform(1, 0, 0, 1, 0, 0);
          g.fillStyle = kind === 'unlock' ? '#fff' : '#000';
          g.fillRect(0, 0, W, H);
          finish(false);
          return;
        }
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.fillStyle = kind === 'unlock' ? `rgba(255,255,255,${k * 0.5})` : `rgba(0,0,0,${k * 0.5})`;
        g.fillRect(0, 0, W, H);
        return;
      }
      if (t >= duration) {
        scene.draw(g, duration - 1e-3);
        finish(true);
        return;
      }
      try {
        scene.draw(g, t);
        if (kind === 'credits' && holdingSpeedup) {
          const uHud = H / 720;
          const bw = 92 * uHud;
          const bh = 30 * uHud;
          const bx = W - bw - 22 * uHud;
          const by = H - bh - 18 * uHud;
          g.save();
          g.setTransform(1, 0, 0, 1, 0, 0);
          g.fillStyle = 'rgba(42, 46, 68, 0.56)';
          rrect(g, bx, by, bw, bh, bh * 0.5);
          g.fill();
          g.fillStyle = '#ffffff';
          g.font = `800 ${Math.round(13 * uHud)}px ${SANS}`;
          g.textAlign = 'center';
          g.textBaseline = 'middle';
          g.fillText('>> 4×', bx + bw * 0.5, by + bh * 0.5);
          g.restore();
        }
      } catch {
        finish(true);
      }
    };
    const onVis = () => {
      if (finished) return;
      if (document.hidden) {
        if (!paused) {
          onPointerCancel();
          acc = now();
          paused = true;
          cancelAnimationFrame(raf);
          stopAudio(0.03);
        }
      } else if (paused) {
        paused = false;
        segStart = performance.now();
        lastFrameAt = performance.now();
        startAudio();
        raf = requestAnimationFrame(frame);
      }
    };
    const triggerSkip = () => {
      if (!skippable || finished || skipFrom >= 0 || now() < 0.6) return;
      setSpeedScale(1);
      holdingSpeedup = false;
      skipFrom = now();
      stopAudio(0.25);
    };
    const onPointerDown = (ev) => {
      if (finished || skipFrom >= 0) return;
      if (kind !== 'credits') {
        triggerSkip();
        return;
      }
      if (holdPointerId != null) return;
      holdPointerId = ev.pointerId ?? 'mouse';
      holdDownAt = performance.now();
      holdActivated = false;
      window.clearTimeout(holdTimer);
      holdTimer = window.setTimeout(() => {
        if (finished || skipFrom >= 0 || holdPointerId == null) return;
        holdActivated = true;
        holdingSpeedup = true;
        setSpeedScale(4.0);
      }, 200);
    };
    const onPointerCancel = () => {
      window.clearTimeout(holdTimer);
      holdTimer = 0;
      holdPointerId = null;
      if (holdingSpeedup) {
        holdingSpeedup = false;
        setSpeedScale(1);
      }
    };
    const onPointerUp = (ev) => {
      if (kind !== 'credits') return;
      const pid = ev.pointerId ?? 'mouse';
      if (holdPointerId == null || (ev.pointerId != null && holdPointerId !== pid)) return;
      const wasHeld = holdActivated || (performance.now() - holdDownAt >= 200);
      onPointerCancel();
      if (!wasHeld) triggerSkip();
    };
    const onKeyDown = (ev) => {
      if (kind !== 'credits' || finished || skipFrom >= 0) return;
      if (ev.code === 'Space' || ev.code === 'ArrowDown' || ev.code === 'ArrowRight') {
        if (!holdingSpeedup) {
          holdingSpeedup = true;
          setSpeedScale(4.0);
        }
      }
    };
    const onKeyUp = (ev) => {
      if (kind !== 'credits') return;
      if (ev.code === 'Space' || ev.code === 'ArrowDown' || ev.code === 'ArrowRight') {
        if (holdingSpeedup) {
          holdingSpeedup = false;
          setSpeedScale(1);
        }
      }
    };
    // Watchdog: if frames stop arriving while visible (GPU hang, throttled WebView) or the clock
    // overruns, end the cutscene anyway so the player can never be stuck on a black screen.
    const watchdog = window.setInterval(() => {
      if (finished || paused || document.hidden) return;
      if (performance.now() - lastFrameAt > 3000 || now() > duration + 3) finish(true);
    }, 500);
    document.addEventListener('visibilitychange', onVis);
    canvas.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('blur', onPointerCancel);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('resize', fit);
    raf = requestAnimationFrame(frame);

    return {
      abort() { finish(null); },
      skip() { triggerSkip(); },
      get time() { return now(); },
    };
  }

  // Offline single-frame render (MP4 export / tests). Scenes are cached per size + name.
  const frameCache = new Map();
  function renderFrame(kind, t, ctx, W, H, opts = {}) {
    const key = `${kind}|${W}x${H}|${opts.playerName || ''}`;
    let scene = frameCache.get(key);
    if (!scene) {
      scene = FACTORIES[kind](W, H, opts);
      frameCache.set(key, scene);
    }
    scene.draw(ctx, t);
  }

  window.FinaleCutscene = {
    play,
    prepare,
    renderFrame,
    renderAudio,
    loadAssets,
    durations: { ...DUR },
    audioDurations: { ...AUDIO_DUR },
    content: CONTENT,
  };
})();

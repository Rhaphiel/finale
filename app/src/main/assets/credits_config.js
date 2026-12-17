/* credits_config.js — 制作组名单（Credits）的全部文字、分组与图片，改这一个文件即可。
 *
 * 播放时机：玩家第一次完走（LIVE CLEAR）YOUNITHM 时，在 LIVE CLEAR 横幅之后、结算画面之前自动播放；
 * 之后在 YOUNITHM 的演出准备页点「STAFF」可以重看。播放中点一下画面即可跳过。
 *
 * 修改说明
 * - sections：一组 = 一个「—— 分类 ——」标题 + 若干行「职位 | 名字」。names 写多个名字会自动换行。
 * - thanks：特别致谢。useGroupMembers: true 会把 cutscene.js 里 CONTENT.nicknames 的 455 位群友
 *   全部排成多列滚过去；extraNames 可以再补名字（排在群友名单前面）。
 * - images：右侧轮播图，按顺序出现。路径相对于 app/src/main/assets/。
 *     mode: 'art'  插画：铺满右侧并向左羽化进白底（适合封面、背景图）
 *     mode: 'card' 纪念卡片：截图做成带阴影的卡片（适合聊天截图），caption 写在卡片下方，可留空
 *   新增图片请放到 app/src/main/assets/credits/，建议宽或高不超过 1200 像素。
 * - closing：名单滚完后居中出现的收束寄语，一行一句。
 * - music.src：想用真正的音乐文件时填路径（例如 'credits/staff_roll.mp3'）；留 null 则用内置的
 *   72 BPM 钢琴 + 八音盒 + 弦乐合成曲。
 * - duration：总长度（秒）。名单滚动速度会按内容自动算，内容越多滚得越快。
 * 改完记得把 index.html 里的 ?v= 版本号加 1。
 */
window.FINALE_CREDITS = {
  duration: 128,

  title: '排位群终章',
  subtitle: 'pjsk国服排位交流小窝 成立五百日纪念活动',

  sections: [
    {
      heading: 'Production',
      rows: [
        { role: '企划', names: ['塩'] },
        { role: '制作统筹', names: ['塩'] },
      ],
    },
    {
      heading: 'Story',
      rows: [
        { role: '主笔', names: ['塩'] },
        { role: '策划', names: ['BlooDNYAA'] },
      ],
    },
    
    {
      heading: 'Charts',
      rows: [
        { role: 'You & 合図  WISH III', names: ['BlooDNYAA as “us”'] },
        { role: 'You & 合図  HOPE V', names: ['BlooDNYAA as “YOU”'] },
        { role: 'You & 合図  ADIEU VII', names: ['BlooDNYAA as “Memories of 「pwq」 with TEAM{A&B}”'] },
        { role: 'YOUNITHM  AETHEREAL X', names: ['塩vs. 曲喵 vs. 一ノ瀬凌 as “Remnant of Memories”'] },
      ],
    },
    { 
      heading: 'Programming / Design', 
      rows: [ 
        { role: '程序', names: ['塩','Gemini'] }, 
        { role: 'UI / 演出', names: ['Claude'] }, 
        { role : '制作协力', names: ['H12838'] }, 
      ],
    },
  ],

  thanks: {
    heading: 'And You.',
    lead: '今后也请多多支持排位群！',
    useGroupMembers: true,
    extraNames: [],
    columns: 3,
  },

  closing: [
    '排位群能活到五百天，离不开大家的活跃日常',
    '千日之时，我们能否再见呢',
  ],

  images: [
    { src: 'charts/you_and_aizu_cover.png', mode: 'art' },
    { src: 'credits/memory_01.jpg', mode: 'card', caption: '' },
    { src: 'media/night-room.webp', mode: 'art' },
    { src: 'credits/memory_02.jpg', mode: 'card', caption: '' },
    { src: 'credits/memory_03.jpg', mode: 'card', caption: '' },
    { src: 'pjsk/bg/bg_home_finale.jpg', mode: 'art' },
    { src: 'credits/memory_04.jpg', mode: 'card', caption: '' },
    { src: 'credits/memory_05.jpg', mode: 'card', caption: '' },
    { src: 'credits/memory_06.jpg', mode: 'card', caption: '' },
    { src: 'charts/younithm_cover.png', mode: 'art' },
  ],

  music: {
    src: null,
    volume: 0.9,
  },
};

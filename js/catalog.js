/** 书体目录。render 是渲染用的笔性参数，about 供界面与 Claude 参考。 */
export const STYLES = [
  { id: 'xiaozhuan', script: '篆书', name: '说文小篆', sample: '永', form: 't', mode: 'flow', turn: 0.55, tempo: 0.8,
    about: '圆转匀净，藏头护尾，如玉箸画沙。', scale: 1.0,
    render: { rough: 0.10, dry: 0.10, wet: 0.25, weight: 0.0 } },
  { id: 'hanli', script: '隶书', name: '汉隶', sample: '永', form: 't', mode: 'ref', tempo: 0.85,
    about: '蚕头燕尾，结体扁方，波磔舒展。', scale: 1.0,
    render: { rough: 0.20, dry: 0.20, wet: 0.30, weight: 0.0 } },
  { id: 'yankai', script: '楷书', name: '颜体', sample: '永', form: 't', mode: 'ref', tempo: 0.95,
    about: '横轻竖重，外拓宽博，筋力内含。', scale: 1.0,
    render: { rough: 0.10, dry: 0.12, wet: 0.35, weight: 0.0 } },
  { id: 'weibei', script: '楷书', name: '魏碑', sample: '永', form: 's', mode: 'ref', tempo: 0.95,
    about: '方笔峻利，斜画紧结，刀味犹存。', scale: 1.0,
    render: { rough: 0.22, dry: 0.18, wet: 0.15, weight: 0.0 } },
  { id: 'zhengkai', script: '楷书', name: '正楷', sample: '永', form: 's', mode: 'ref', tempo: 1.0,
    about: '起收分明，端正平稳，宜于临习。', scale: 1.0,
    render: { rough: 0.08, dry: 0.10, wet: 0.30, weight: -0.004 } },
  { id: 'bangshu', script: '楷书', name: '榜书楷', sample: '永', form: 's', mode: 'ref', tempo: 1.05,
    about: '笔力沉雄，点画丰厚，宜写大字匾额。', scale: 1.02,
    render: { rough: 0.16, dry: 0.26, wet: 0.35, weight: 0.0 } },
  { id: 'xingkai', script: '行书', name: '行楷', sample: '永', form: 's', mode: 'ref', tempo: 1.25,
    about: '楷法行意，轻健爽利，疏朗可读。', scale: 1.08,
    render: { rough: 0.10, dry: 0.20, wet: 0.25, weight: 0.002 } },
  { id: 'xingshu', script: '行书', name: '行书', sample: '永', form: 't', mode: 'ref', tempo: 1.35,
    about: '牵丝映带，行云流水，收放自如。', scale: 1.04,
    render: { rough: 0.10, dry: 0.26, wet: 0.30, weight: 0.0 } },
  { id: 'xingcao', script: '行书', name: '行草', sample: '永', form: 's', mode: 'flow', turn: 0.35, tempo: 1.6,
    about: '侧锋取势，跌宕欹侧，浓淡相生。', scale: 1.1,
    render: { rough: 0.16, dry: 0.36, wet: 0.35, weight: 0.0 } },
  { id: 'jincao', script: '草书', name: '今草', sample: '永', form: 's', mode: 'flow', turn: 0.2, tempo: 1.9,
    about: '省并连绵，使转圆活，一气呵成。', scale: 1.12,
    render: { rough: 0.12, dry: 0.42, wet: 0.30, weight: 0.003 } },
];
export const SCRIPTS = [...new Set(STYLES.map((s) => s.script))];
export const styleOf = (id) => STYLES.find((s) => s.id === id) || STYLES[7];

/** 纸 / 墨 */
export const PAPERS = [
  { id: 'xuan', name: '宣纸', base: [246, 241, 229], ink: [24, 21, 20], fibre: 1, mode: 0 },
  { id: 'aged', name: '仿古', base: [226, 205, 164], ink: [30, 22, 16], fibre: 1.3, mode: 0 },
  { id: 'gold', name: '洒金红', base: [176, 38, 28], ink: [20, 12, 10], fibre: 0.6, mode: 0, flecks: true },
  { id: 'indigo', name: '瓷青泥金', base: [27, 38, 58], ink: [214, 172, 92], fibre: 0.7, mode: 1 },
  { id: 'stele', name: '碑拓', base: [30, 29, 28], ink: [232, 227, 214], fibre: 0.4, mode: 2 },
];
export const paperOf = (id) => PAPERS.find((p) => p.id === id) || PAPERS[0];

export const FORMATS = [
  { id: 'auto', name: '自适' },
  { id: 'scroll', name: '条幅' },
  { id: 'square', name: '斗方' },
  { id: 'banner', name: '横披' },
  { id: 'couplet', name: '对联' },
];

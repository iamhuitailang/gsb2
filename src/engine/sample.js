/**
 * sample.js — 内置讲义样例：短文 + 图框 + 小测题。
 *
 * 刻意构造的场景：
 *   - 「四、扩展阅读」标题在默认排版下落在某页最底部，正文被挤到下一页（孤立标题）
 *   - 图框 + 图注、小测题干 + 选项是天然的「与下段同页」保留组
 *   - 保留组可被用户打开/关闭；内置一个超长保留组用于演示 keep-overflow 诊断
 *
 * keepWithNext 的默认值只作为初始建议，用户可对任意块切换。
 */

export const SAMPLE_ID = 'sample-v1';

export function buildSampleBlocks() {
  return [
    {
      id: 'h-title',
      type: 'heading',
      level: 1,
      text: '讲义：水循环与河流地貌',
      keepWithNext: true,
    },
    {
      id: 'p-lead',
      type: 'paragraph',
      text: '本讲义配合课堂演示使用，包含短文阅读、示意图与课后小测。建议在打印预览中逐页检查标题、图框与题干是否与后续内容保持在同一页。',
      keepWithNext: false,
    },
    {
      id: 'h-sec1',
      type: 'heading',
      level: 2,
      text: '一、短文：水的旅行',
      keepWithNext: true,
    },
    {
      id: 'p-1',
      type: 'paragraph',
      text: '地球上的水始终处于运动之中。海洋与陆地表面的水在太阳辐射作用下蒸发，成为大气中的水汽；水汽随气流输送，在遇冷时凝结成云，并以雨、雪等降水形式回到地面。',
      keepWithNext: false,
    },
    {
      id: 'p-2',
      type: 'paragraph',
      text: '落到陆地的降水一部分被植物截留并重新蒸腾，一部分渗入地下成为地下水，还有一部分沿坡面汇集形成地表径流，最终经由河流返回海洋，完成一次完整的水循环。',
      keepWithNext: false,
    },
    {
      id: 'p-3',
      type: 'paragraph',
      text: '水循环不断塑造着地表形态：流水的侵蚀作用切出峡谷，搬运作用把泥沙带往下游，沉积作用则在出山口与河口形成冲积扇和三角洲。',
      keepWithNext: false,
    },
    {
      id: 'fig-cycle',
      type: 'figure',
      label: '图 1',
      caption: '水循环过程示意：蒸发、输送、凝结、降水与径流',
      svg: 'cycle',
      heightHint: 230,
      keepWithNext: true,
    },
    {
      id: 'h-sec2',
      type: 'heading',
      level: 2,
      text: '二、图框：河流的三种沉积地貌',
      keepWithNext: true,
    },
    {
      id: 'p-4',
      type: 'paragraph',
      text: '河流在流速降低时携带能力下降，所搬运的物质依次沉积。颗粒大的砾石先沉积，细小的黏土可以被带到很远的地方，由此形成不同的沉积地貌。',
      keepWithNext: false,
    },
    {
      id: 'fig-delta',
      type: 'figure',
      label: '图 2',
      caption: '三角洲结构示意：河道分汊与水下沉积体',
      svg: 'delta',
      heightHint: 210,
      keepWithNext: true,
    },
    {
      id: 'p-5',
      type: 'paragraph',
      text: '三角洲地区地势平坦、土壤肥沃、水源充足，往往成为农业发达、人口稠密的区域，但也面临海水倒灌与地面沉降等问题。',
      keepWithNext: false,
    },
    // —— 以下内容的体量经过设计：默认 A4 / 常规边距下，
    //    h-sec3 标题会恰好落在第一页页尾，正文翻到第二页，形成“孤立标题” ——
    {
      id: 'p-6',
      type: 'paragraph',
      text: '在山区，河流以下蚀为主，河谷横剖面呈窄深的“V”形；进入平原后侧蚀加强，河谷展宽，河曲发育，洪水期自然裁弯取直后还会留下牛轭湖。',
      keepWithNext: false,
    },
    {
      id: 'p-7',
      type: 'paragraph',
      text: '观察一条河流时，可以从河床坡度、河谷形态、沉积物颗粒与河岸植被四个方面入手，判断它所处的发育阶段。',
      keepWithNext: false,
    },
    {
      id: 'p-7b',
      type: 'paragraph',
      text: '河谷的横剖面记录了河流长期作用的结果：谷底由河床与河漫滩组成，谷坡上常保留着因地壳抬升而形成的河流阶地，阶地数量越多通常代表抬升次数越多。',
      keepWithNext: false,
    },
    {
      id: 'p-7c',
      type: 'paragraph',
      text: '河漫滩在洪水期被淹没、枯水期出露，表层沉积细砂与黏土，下层则是河床相的砾石，这种“上细下粗”的二元结构是识别古河道的重要依据。',
      keepWithNext: false,
    },
    {
      id: 'p-7d',
      type: 'paragraph',
      text: '河流阶地是原先的谷底因地壳抬升、河流下切而高出洪水位的阶梯状地形。阶地面较为平坦，覆盖着河漫滩相沉积物，前缘多以陡坎与现代河床相接，是新构造运动的直接证据。',
      keepWithNext: false,
    },
    {
      id: 'p-7e',
      type: 'paragraph',
      text: '在野外考察中，还可以通过沉积物的分选性、磨圆度与层理构造判断古水流方向：斜层理的倾向指向下游，砾石的扁平面通常倾向上游，这些线索共同还原了古河流的形态。',
      keepWithNext: false,
    },
    {
      id: 'p-7f',
      type: 'paragraph',
      text: '需要注意的是，河流地貌并非孤立发育：构造抬升决定了下切的基准面变化，气候波动改变了径流量与植被覆盖，海平面升降则控制着河口段的侵蚀与堆积，三者叠加才有了今天所见的河谷形态。',
      keepWithNext: false,
    },
    {
      id: 'p-7g',
      type: 'paragraph',
      text: '此外，人类活动正在成为不可忽视的营力：水库拦沙使下游河床由淤积转为冲刷，护岸工程约束了河曲的自然摆动，采砂则直接改变河床的高程与沉积物结构。',
      keepWithNext: false,
    },
    {
      id: 'h-sec3',
      type: 'heading',
      level: 2,
      text: '三、案例：长江口的崇明岛',
      keepWithNext: false, // 默认关闭，制造孤立标题；在预览中打开此开关即可解决
      orphanDemo: true,
    },
    {
      id: 'p-8',
      type: 'paragraph',
      text: '崇明岛是我国第三大岛，由长江携带的泥沙在入海口不断沉积形成，至今仍在缓慢扩大。它的存在直接体现了流水沉积作用的规模与速度。',
      keepWithNext: false,
    },
    {
      id: 'p-9',
      type: 'paragraph',
      text: '由于地转偏向力的影响，长江口主泓周期性摆动，岛屿南北两侧的淤涨速度并不相同，这也是河口地貌研究中的经典观察点。',
      keepWithNext: false,
    },
    {
      id: 'p-9a',
      type: 'paragraph',
      text: '从更长的时间尺度看，崇明岛的淤涨并非匀速：历史上黄河曾长期夺淮入海，改变了整个东海沿岸流的泥沙配比，长江口的沉积格局也随之发生过显著调整。',
      keepWithNext: false,
    },
    {
      id: 'p-9b',
      type: 'paragraph',
      text: '除崇明岛外，我国珠江口的滩涂、渤海湾的黄河三角洲同样处在持续淤涨之中；对比不同河口的沉积速率，可以直观理解河流输沙量与海洋动力之间的长期平衡。',
      keepWithNext: false,
    },
    {
      id: 'p-9c',
      type: 'paragraph',
      text: '河口还存在一种特殊的“咸淡水混合”现象：涨潮时海水沿河床上溯形成咸水楔，枯水期可深入河道数十公里，直接影响沿岸城市的取水口选址与水质调度。',
      keepWithNext: false,
    },
    {
      id: 'p-9d',
      type: 'paragraph',
      text: '因此，理解一个河口不能只看河流本身，还要把潮汐、波浪、沿岸流与人类工程放进同一个系统里观察，这正是本案例希望传达的综合分析方法。',
      keepWithNext: false,
    },
    {
      id: 'h-sec4',
      type: 'heading',
      level: 2,
      text: '四、课堂小测',
      keepWithNext: true,
    },
    {
      id: 'quiz-1',
      type: 'quiz',
      stem: '1. 下列关于水循环环节的排序，正确的是（ ）',
      options: [
        'A. 蒸发 → 凝结 → 降水 → 径流',
        'B. 降水 → 蒸发 → 径流 → 凝结',
        'C. 径流 → 降水 → 蒸发 → 凝结',
        'D. 凝结 → 径流 → 降水 → 蒸发',
      ],
      answer: 'A',
      keepWithNext: true, // 题干与选项必须同页
    },
    {
      id: 'quiz-2',
      type: 'quiz',
      stem: '2. 河流入海口形成三角洲的主要外力作用是（ ）',
      options: [
        'A. 风力沉积',
        'B. 流水沉积',
        'C. 冰川侵蚀',
        'D. 海浪侵蚀',
      ],
      answer: 'B',
      keepWithNext: true,
    },
    {
      id: 'quiz-3',
      type: 'quiz',
      stem: '3. 简述山区河谷与平原河谷在形态上的主要差异，并各举一种典型地貌。',
      options: [
        '答题区：____________________________________________',
        '____________________________________________________',
      ],
      answer: null,
      keepWithNext: true,
    },
    {
      id: 'h-ext',
      type: 'heading',
      level: 2,
      text: '五、扩展阅读（超长保留组演示）',
      keepWithNext: true,
    },
    {
      id: 'p-ext-1',
      type: 'paragraph',
      text: '【保留组起点】本节的全部段落被设置为连续「与下段同页」，其总高度超过任何单页容量，用于演示引擎如何报告 keep-overflow：规则无法兼顾时，应在诊断面板明确指出是哪一条规则、涉及哪些块。',
      keepWithNext: true,
    },
    {
      id: 'p-ext-2',
      type: 'paragraph',
      text: '喀斯特地貌是可溶性岩石（如石灰岩）在水的化学溶蚀与机械作用下形成的地貌类型，地表常见石芽、溶沟、峰林与落水洞，地下则发育溶洞与地下河。',
      keepWithNext: true,
    },
    {
      id: 'p-ext-3',
      type: 'paragraph',
      text: '我国云贵高原是喀斯特地貌分布最广、类型最全的区域之一。溶洞内的石钟乳、石笋与石柱，都是碳酸钙长期沉积的产物，生长速度以毫米每百年计。',
      keepWithNext: true,
    },
    {
      id: 'p-ext-4',
      type: 'paragraph',
      text: '喀斯特区地表水容易渗漏，工程建设中需要特别关注地基塌陷与水库防渗问题；旅游开发则应控制洞内二氧化碳浓度与钟乳石保护。',
      keepWithNext: true,
    },
    {
      id: 'p-ext-5',
      type: 'paragraph',
      text: '峰丛与峰林是喀斯特地貌成熟期的标志：前者基部相连、山峰簇拥，后者基座已被溶蚀分离、孤峰拔起。桂林—阳朔一带的漓江两岸即是典型的峰林平原。',
      keepWithNext: true,
    },
    {
      id: 'p-ext-6',
      type: 'paragraph',
      text: '溶洞中的化学沉积遵循“滴水碳酸钙”机制：含碳酸氢钙的滴水在洞内压力变化下释放二氧化碳，碳酸钙析出并逐层堆叠，石钟乳向下生长、石笋向上生长，二者相接即成石柱。',
      keepWithNext: true,
    },
    {
      id: 'p-ext-7',
      type: 'paragraph',
      text: '天坑是喀斯特地区特有的大型负地形，由地下溶洞顶部在重力作用下整体塌陷形成，四周崖壁陡立、直径与深度常达数百米，往往与地下河系统相连。',
      keepWithNext: true,
    },
    {
      id: 'p-ext-7b',
      type: 'paragraph',
      text: '地下河的出口常表现为水量稳定的大型泉眼，枯水期仍能维持相当流量；雨季时落水洞消纳不及，洼地积水成湖，是喀斯特水文过程最直观的窗口。',
      keepWithNext: true,
    },
    {
      id: 'p-ext-7c',
      type: 'paragraph',
      text: '钙华是另一种常见的喀斯特沉积：富含碳酸钙的泉水出露地表后，因温度与压力变化快速析出钙质，逐级堆叠成堤埂与水池，四川黄龙沟即是规模宏大的钙华景观。',
      keepWithNext: true,
    },
    {
      id: 'p-ext-7d',
      type: 'paragraph',
      text: '在喀斯特地区修建水库，坝址必须避开隐伏溶洞与破碎带，并通过灌浆帷幕封堵渗漏通道；交通隧道施工中遭遇突水突泥，也多与未探明的地下河管道有关。',
      keepWithNext: true,
    },
    {
      id: 'p-ext-8',
      type: 'paragraph',
      text: '【保留组终点】读到这里时，诊断面板应当出现一条 keep-overflow 记录，并说明保留组的起止块与超出高度；该规则无法兼顾，但每一段文字仍须完整出现且不重复。',
      keepWithNext: false,
    },
  ];
}

export function buildInitialState() {
  return {
    docId: SAMPLE_ID,
    blocks: buildSampleBlocks(),
    manualBreaks: [], // { id, afterBlockId, createdAt }
  };
}

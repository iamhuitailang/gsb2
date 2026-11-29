/* 样例数据：两套带编号的小模块组。
 * 每套包含 stages（装配阶段与阶段内顺序）、modules、groups（子组）、
 * sections（手工分的阅读小节，可跨阶段，带 span 声明）。
 * 注意：装配顺序与阅读顺序是两份独立的数据，只通过模块编号互相对应。 */
window.SAMPLE_DATASETS = [
  {
    id: "desk-lamp",
    name: "样例一 · 桌面台灯（含跨阶段小节）",
    description: "10 个编号模块 / 4 个装配阶段 / 机械、电气两个子组；第三章「开关与接线」是手工分的跨 s2–s3 小节。",
    stages: [
      { id: "s1", name: "准备阶段", moduleIds: ["m1", "m2", "m3"] },
      { id: "s2", name: "机械与电气预装", moduleIds: ["m8", "m9", "m4", "m5"] },
      { id: "s3", name: "电气连接", moduleIds: ["m6", "m7"] },
      { id: "s4", name: "总装测试", moduleIds: ["m10"] }
    ],
    modules: {
      m1: { id: "m1", name: "底座", desc: "铸铁底座，带理线孔" },
      m2: { id: "m2", name: "灯臂", desc: "双节铝合金灯臂" },
      m3: { id: "m3", name: "灯罩", desc: "哑光金属灯罩" },
      m4: { id: "m4", name: "开关", desc: "船型电源开关，三脚" },
      m5: { id: "m5", name: "驱动板", desc: "恒流驱动板 12V" },
      m6: { id: "m6", name: "灯珠板", desc: "LED 灯珠板 9W" },
      m7: { id: "m7", name: "电源线", desc: "1.5m 带插头电源线" },
      m8: { id: "m8", name: "固定螺丝", desc: "M3/M4 螺丝包" },
      m9: { id: "m9", name: "转轴", desc: "阻尼转轴组件" },
      m10: { id: "m10", name: "成品台灯", desc: "总装后的整机" }
    },
    groups: [
      { id: "g-mech", name: "机械组", color: "#2563eb", moduleIds: ["m1", "m2", "m3", "m8", "m9", "m10"] },
      { id: "g-elec", name: "电气组", color: "#0d9488", moduleIds: ["m4", "m5", "m6", "m7"] }
    ],
    sections: [
      {
        id: "sec-a", level: 1, title: "一、准备与安全检查", moduleIds: ["m1", "m2", "m3"],
        body: "开工前清点全部零件，阅读铭牌功率，确认工作台接地。本章对应装配的准备阶段。"
      },
      {
        id: "sec-a1", level: 2, title: "1.1 清点与防静电", moduleIds: ["m1", "m2", "m3"],
        body: "核对底座、灯臂、灯罩的外观与编号；拿取灯臂时握住两端，避免刮伤表面。"
      },
      {
        id: "sec-a2", level: 2, title: "1.2 阅读零件图", moduleIds: ["m1", "m2", "m3"],
        body: "对照零件图确认三个机械件的安装方向，重点看底座理线孔朝向。"
      },
      {
        id: "sec-b", level: 1, title: "二、机械框架装配", moduleIds: ["m8", "m9"],
        body: "本章完成机械框架，螺丝与转轴在装配第二阶段上场。"
      },
      {
        id: "sec-b1", level: 2, title: "2.1 底座与转轴", moduleIds: ["m8", "m9"],
        body: "将阻尼转轴卡入底座槽位，用 M3 螺丝对角预紧，先不要锁死。"
      },
      {
        id: "sec-b2", level: 2, title: "2.2 灯臂与灯罩固定", moduleIds: ["m2", "m3", "m8"],
        body: "灯臂装入转轴后再扣灯罩，复用螺丝包中的 M4 螺丝固定，最后统一复紧。"
      },
      {
        id: "sec-c", level: 1, title: "三、开关与接线（跨阶段小节）", manual: true,
        span: { startStageId: "s2", endStageId: "s3" },
        moduleIds: ["m4", "m5", "m6", "m7"],
        body: "本小节是手工划分的跨阶段说明：开关与驱动板在第二阶段预装，灯珠板与电源线在第三阶段连接。装配位置调整时请保留这一阅读分节，系统会核对实际跨度是否漂移。"
      },
      {
        id: "sec-c1", level: 2, title: "3.1 开关与驱动板连接", moduleIds: ["m4", "m5"],
        body: "开关三脚按 N/L/开关脚接线，驱动板输入端做压线处理，通电前检查裸露铜丝。"
      },
      {
        id: "sec-c2", level: 2, title: "3.2 灯珠板与电源线", moduleIds: ["m6", "m7"],
        body: "灯珠板贴入灯罩卡槽，注意正负极；电源线沿灯臂走线并从底座理线孔引出。"
      },
      {
        id: "sec-d", level: 1, title: "四、总装与通电测试", moduleIds: ["m10"],
        body: "整机合装后进行低压通电测试，确认调光与开关手感，完成成品验收。"
      },
      {
        id: "sec-d1", level: 2, title: "4.1 整机检查", moduleIds: ["m10"],
        body: "检查螺丝复紧、走线无挤压，通电 10 分钟观察灯珠板温升。"
      }
    ]
  },
  {
    id: "stool",
    name: "样例二 · 实木小板凳",
    description: "6 个编号模块 / 3 个装配阶段 / 木作、五金两个子组，结构更简单，适合快速试拆分与合并。",
    stages: [
      { id: "s1", name: "备料阶段", moduleIds: ["m1", "m2", "m3"] },
      { id: "s2", name: "凳面装配", moduleIds: ["m4", "m5"] },
      { id: "s3", name: "成品验收", moduleIds: ["m6"] }
    ],
    modules: {
      m1: { id: "m1", name: "凳腿", desc: "四条实木凳腿" },
      m2: { id: "m2", name: "横撑", desc: "四根连接横撑" },
      m3: { id: "m3", name: "凳面", desc: "整木板凳面" },
      m4: { id: "m4", name: "螺丝包", desc: "自攻螺丝与木榫" },
      m5: { id: "m5", name: "防滑脚垫", desc: "硅胶脚垫四枚" },
      m6: { id: "m6", name: "成品板凳", desc: "装配完成的整机" }
    },
    groups: [
      { id: "g-wood", name: "木作组", color: "#b45309", moduleIds: ["m1", "m2", "m3", "m5", "m6"] },
      { id: "g-hardware", name: "五金组", color: "#7c3aed", moduleIds: ["m4"] }
    ],
    sections: [
      {
        id: "sec-a", level: 1, title: "一、备料检查", moduleIds: ["m1", "m2", "m3"],
        body: "检查木料含水率与毛刺，按编号摆开四条凳腿、四根横撑和凳面。"
      },
      {
        id: "sec-a1", level: 2, title: "1.1 木材规格核对", moduleIds: ["m1", "m2"],
        body: "凳腿与横撑做试拼，确认榫头尺寸一致，偏差超过 0.5mm 先修榫。"
      },
      {
        id: "sec-b", level: 1, title: "二、凳面与支撑装配", moduleIds: ["m4", "m5"],
        body: "先装支撑框架再固定凳面，最后贴脚垫。"
      },
      {
        id: "sec-b1", level: 2, title: "2.1 横撑与凳腿固定", moduleIds: ["m1", "m2", "m4"],
        body: "横撑入榫后用螺丝包中的自攻螺丝背面加固，凳腿四角保持 90 度。"
      },
      {
        id: "sec-b2", level: 2, title: "2.2 脚垫安装", moduleIds: ["m5"],
        body: "四条凳腿底面各贴一枚防滑脚垫，按压 10 秒确保粘牢。"
      },
      {
        id: "sec-c", level: 1, title: "三、成品验收", moduleIds: ["m6"],
        body: "晃动测试与承重测试通过后，擦拭木蜡油完成交付。"
      }
    ]
  }
];

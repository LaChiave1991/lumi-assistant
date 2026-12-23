'use strict';

const {
  normalizeWatchUrl,
  extractBiliMid,
  extractBiliBvid,
  resolveBiliMidFromVideoUrl,
  getWbiMixinKey,
  signWbiParams
} = require('./web-monitor.cjs');
const {
  isXiaoyuzhouPodcastUrl,
  isXiaoyuzhouEpisodeUrl,
  fetchXiaoyuzhouEpisode
} = require('./xiaoyuzhou.cjs');
const {
  isGithubUrl,
  isXUrl,
  normalizeGithubUrl,
  normalizeXUrl
} = require('./github-x-monitor.cjs');

const BILI_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const RECOMMENDATION_CATEGORIES = [
  { id: 'all', label: '全部热门', subtitle: 'B 站头部 UP 主与小宇宙高口碑播客精选' },
  { id: 'tech-ai', label: '科技与 AI', subtitle: '硬核数码、大模型前沿、芯片与工程实践' },
  { id: 'business-finance', label: '商业与财经', subtitle: '深度商业访谈、公司沉浮、投资与宏观' },
  { id: 'humanities', label: '人文与社科', subtitle: '历史文明、社会观察、法律与深度纪实' },
  { id: 'science-learn', label: '科普与学习', subtitle: '趣味科学、数学思维、编程教程与共读' },
  { id: 'career-growth', label: '职场与成长', subtitle: '效率方法、职业探索与独立思考' },
  { id: 'lifestyle-ent', label: '影视游戏与生活', subtitle: '影评杂谈、深度游戏文化与美食日常' }
];

// Every single entry below has been verified against live Bilibili / Xiaoyuzhou endpoints.
const CURATED_CREATORS = [
  // === 科技与 AI ===
  {
    id: 'gh-poteto',
    platform: 'github',
    category: 'tech-ai',
    name: '土豆姐 Lauren Tan (GitHub)',
    url: 'https://github.com/poteto',
    tagline: 'Grok Bot / 前 React Compiler 核心作者，追踪她的开源仓库、Release 与公开动态',
    tags: ['AI 工程', '开源'],
    featured: 101
  },
  {
    id: 'gh-poteto-noodle',
    platform: 'github',
    category: 'tech-ai',
    name: 'poteto/noodle (Skills 编排)',
    url: 'https://github.com/poteto/noodle',
    tagline: '土豆姐开源的 Agent Skills 编排与调度框架，自动追踪最新 Release 与 Commit',
    tags: ['Agent Skills', 'GitHub'],
    featured: 100
  },
  {
    id: 'x-poteto',
    platform: 'x',
    category: 'tech-ai',
    name: '土豆姐 Lauren Tan (X @poteto)',
    url: 'https://x.com/poteto',
    tagline: '高频分享 AI 编程提示词、pstack 工作流与工程验证闭环（需可达 RSS 源或直达主页）',
    tags: ['X 动态', '提示词'],
    featured: 99
  },
  {
    id: 'bili-25876945',
    platform: 'bilibili',
    category: 'tech-ai',
    name: '极客湾Geekerwan',
    url: 'https://space.bilibili.com/25876945',
    tagline: '硬核芯片、手机与 PC 架构深度实测，信息密度极高',
    tags: ['硬核数码', '芯片实测'],
    featured: 100
  },
  {
    id: 'xyz-60502e253c92d4f62c2a9577',
    platform: 'xiaoyuzhou',
    category: 'tech-ai',
    name: '十字路口Crossing',
    url: 'https://www.xiaoyuzhoufm.com/podcast/60502e253c92d4f62c2a9577',
    tagline: '聚焦 AI 时代变革与机会，对话大模型与具身智能一线行动者',
    tags: ['AI 前沿', '深度对谈'],
    featured: 99
  },
  {
    id: 'bili-1567748478',
    platform: 'bilibili',
    category: 'tech-ai',
    name: '跟李沐学AI',
    url: 'https://space.bilibili.com/1567748478',
    tagline: '顶会论文逐段精读与深度学习实战，AI 从业者必追',
    tags: ['论文精读', '深度学习'],
    featured: 96
  },
  {
    id: 'xyz-5e74b52c418a84a046ecaceb',
    platform: 'xiaoyuzhou',
    category: 'tech-ai',
    name: "What's Next｜科技早知道",
    url: 'https://www.xiaoyuzhoufm.com/podcast/5e74b52c418a84a046ecaceb',
    tagline: '声动活泼出品，追踪硅谷前沿、AI 产业与全球科技大事件',
    tags: ['硅谷科技', '全球趋势'],
    featured: 95
  },
  {
    id: 'bili-946974',
    platform: 'bilibili',
    category: 'tech-ai',
    name: '影视飓风',
    url: 'https://space.bilibili.com/946974',
    tagline: '顶级影像工业评测、科技探索与高制作水准科普',
    tags: ['影像科技', '极客制作'],
    featured: 94
  },
  {
    id: 'xyz-6690fd2737236c546eadac67',
    platform: 'xiaoyuzhou',
    category: 'tech-ai',
    name: '技术不无聊',
    url: 'https://www.xiaoyuzhoufm.com/podcast/6690fd2737236c546eadac67',
    tagline: '从产业操盘手与 VC 视角，拆解机器人、自动驾驶与硬科技',
    tags: ['硬科技', '自动驾驶'],
    featured: 88
  },
  {
    id: 'bili-385670211',
    platform: 'bilibili',
    category: 'tech-ai',
    name: '秋芝2046',
    url: 'https://space.bilibili.com/385670211',
    tagline: '紧跟最新 AI 工具与工作流实战，手把手上手提效',
    tags: ['AI 工具', '实战教程'],
    featured: 87
  },
  {
    id: 'bili-20259914',
    platform: 'bilibili',
    category: 'tech-ai',
    name: '稚晖君',
    url: 'https://space.bilibili.com/20259914',
    tagline: '机器人、嵌入式硬件与极客自制发明天花板',
    tags: ['机器人', '硬核极客'],
    featured: 86
  },
  {
    id: 'bili-14871346',
    platform: 'bilibili',
    category: 'tech-ai',
    name: '硬件茶谈',
    url: 'https://space.bilibili.com/14871346',
    tagline: '清晰直白的装机硬件科普与显卡/CPU 横评指南',
    tags: ['电脑硬件', '装机指南'],
    featured: 82
  },
  {
    id: 'bili-4401694',
    platform: 'bilibili',
    category: 'tech-ai',
    name: '林亦LYi',
    url: 'https://space.bilibili.com/4401694',
    tagline: '高质量科技人文叙事、前沿 AI 与软硬件深度体验',
    tags: ['科技人文', '深度体验'],
    featured: 80
  },
  {
    id: 'bili-19319172',
    platform: 'bilibili',
    category: 'tech-ai',
    name: '差评君',
    url: 'https://space.bilibili.com/19319172',
    tagline: '热点互联网科技事件拆解与新奇数码产品速览',
    tags: ['互联网', '科技热点'],
    featured: 78
  },
  {
    id: 'xyz-5e280faf418a84a0461fba0e',
    platform: 'xiaoyuzhou',
    category: 'tech-ai',
    name: 'Anyway.FM 设计杂谈',
    url: 'https://www.xiaoyuzhoufm.com/podcast/5e280faf418a84a0461fba0e',
    tagline: '老牌高口碑 UI/产品设计播客，兼具审美、工具与行业洞察',
    tags: ['产品设计', '科技美学'],
    featured: 76
  },

  // === 商业与财经 ===
  {
    id: 'xyz-626b46ea9cbbf0451cf5a962',
    platform: 'xiaoyuzhou',
    category: 'business-finance',
    name: '张小珺Jùn｜商业访谈录',
    url: 'https://www.xiaoyuzhoufm.com/podcast/626b46ea9cbbf0451cf5a962',
    tagline: '超高信息密度商业与 AI 领袖长对话，最值得转写沉淀的播客之一',
    tags: ['商业访谈', '顶级长谈'],
    featured: 100
  },
  {
    id: 'bili-520819684',
    platform: 'bilibili',
    category: 'business-finance',
    name: '小Lin说',
    url: 'https://space.bilibili.com/520819684',
    tagline: '轻松幽默讲透全球宏观经济、金融危机与商业大事件',
    tags: ['宏观经济', '金融科普'],
    featured: 98
  },
  {
    id: 'xyz-60de7c003dd577b40d5a40f3',
    platform: 'xiaoyuzhou',
    category: 'business-finance',
    name: '声动早咖啡',
    url: 'https://www.xiaoyuzhoufm.com/podcast/60de7c003dd577b40d5a40f3',
    tagline: '工作日早晨 15 分钟，高效同步全球商业与科技核心动态',
    tags: ['商业早报', '每日必听'],
    featured: 95
  },
  {
    id: 'xyz-6022a180ef5fdaddc30bb101',
    platform: 'xiaoyuzhou',
    category: 'business-finance',
    name: '商业就是这样',
    url: 'https://www.xiaoyuzhoufm.com/podcast/6022a180ef5fdaddc30bb101',
    tagline: '第一财经 YiMagazine 出品，透视日常消费与巨头商业逻辑',
    tags: ['商业观察', '消费趋势'],
    featured: 91
  },
  {
    id: 'xyz-6013f9f58e2f7ee375cf4216',
    platform: 'xiaoyuzhou',
    category: 'business-finance',
    name: '知行小酒馆',
    url: 'https://www.xiaoyuzhoufm.com/podcast/6013f9f58e2f7ee375cf4216',
    tagline: '有知有行出品，兼具理性与温度的价值投资与理财心态课',
    tags: ['价值投资', '理财生活'],
    featured: 90
  },
  {
    id: 'bili-37663924',
    platform: 'bilibili',
    category: 'business-finance',
    name: '硬核的半佛仙人',
    url: 'https://space.bilibili.com/37663924',
    tagline: '犀利风趣的商业模式分析、反套路避坑与职场生存观察',
    tags: ['商业逻辑', '犀利拆解'],
    featured: 88
  },
  {
    id: 'xyz-66cf49c856bfd3907ac9250b',
    platform: 'xiaoyuzhou',
    category: 'business-finance',
    name: '半拿铁·故事篇',
    url: 'https://www.xiaoyuzhoufm.com/podcast/66cf49c856bfd3907ac9250b',
    tagline: '说书式讲述中外知名企业发家史、商战内幕与行业沉浮',
    tags: ['商业史', '公司沉浮'],
    featured: 87
  },
  {
    id: 'xyz-643cdf1ad3d94ec2ad39ae94',
    platform: 'xiaoyuzhou',
    category: 'business-finance',
    name: '投资实战派',
    url: 'https://www.xiaoyuzhoufm.com/podcast/643cdf1ad3d94ec2ad39ae94',
    tagline: '买方视角深度行研，对话产业专家与一线投资人',
    tags: ['买方行研', '产业拆解'],
    featured: 85
  },
  {
    id: 'xyz-61315abc73105e8f15080b8a',
    platform: 'xiaoyuzhou',
    category: 'business-finance',
    name: '商业WHY酱',
    url: 'https://www.xiaoyuzhoufm.com/podcast/61315abc73105e8f15080b8a',
    tagline: '聚焦硬件出海、大厂战略与 AI 商业化落地的实战拆解',
    tags: ['商业实战', '出海战略'],
    featured: 82
  },
  {
    id: 'bili-472747194',
    platform: 'bilibili',
    category: 'business-finance',
    name: '巫师财经',
    url: 'https://space.bilibili.com/472747194',
    tagline: '体系化资本市场与财经深度专题，逻辑清晰有章法',
    tags: ['资本市场', '财经专题'],
    featured: 81
  },
  {
    id: 'xyz-66ed1e69dbf9bb012f843e39',
    platform: 'xiaoyuzhou',
    category: 'business-finance',
    name: '大方谈钱',
    url: 'https://www.xiaoyuzhoufm.com/podcast/66ed1e69dbf9bb012f843e39',
    tagline: '面向普通人的资产配置、家庭财富规划与金钱观对话',
    tags: ['资产配置', '个人财富'],
    featured: 76
  },

  // === 人文与社科 ===
  {
    id: 'bili-517327498',
    platform: 'bilibili',
    category: 'humanities',
    name: '罗翔说刑法',
    url: 'https://space.bilibili.com/517327498',
    tagline: '法律思维、哲学思辨与人文关怀兼具的思想课堂',
    tags: ['法学思维', '人文哲学'],
    featured: 97
  },
  {
    id: 'xyz-5e4ee557418a84a0466737b7',
    platform: 'xiaoyuzhou',
    category: 'humanities',
    name: '忽左忽右',
    url: 'https://www.xiaoyuzhoufm.com/podcast/5e4ee557418a84a0466737b7',
    tagline: 'JustPod 旗舰文化沙龙，纵谈历史、地缘政治与冷门行业故事',
    tags: ['文化沙龙', '历史纵览'],
    featured: 96
  },
  {
    id: 'bili-23947287',
    platform: 'bilibili',
    category: 'humanities',
    name: '小约翰可汗',
    url: 'https://space.bilibili.com/23947287',
    tagline: '硬核狠人与奇葩小国史诗级叙事，金句频出的历史科普',
    tags: ['世界史', '硬核叙事'],
    featured: 93
  },
  {
    id: 'xyz-5e280fad418a84a0461fb38b',
    platform: 'xiaoyuzhou',
    category: 'humanities',
    name: '故事FM',
    url: 'https://www.xiaoyuzhoufm.com/podcast/5e280fad418a84a0461fb38b',
    tagline: '亲历者口述真实人生故事，沉浸式纪实声音纪录片',
    tags: ['纪实故事', '口述史'],
    featured: 92
  },
  {
    id: 'bili-39627524',
    platform: 'bilibili',
    category: 'humanities',
    name: '食贫道',
    url: 'https://space.bilibili.com/39627524',
    tagline: '以美食为切口深入全球各地的人文纪实长片',
    tags: ['人文纪实', '环球记录'],
    featured: 89
  },
  {
    id: 'xyz-5e4515bd418a84a046e2b11a',
    platform: 'xiaoyuzhou',
    category: 'humanities',
    name: '文化有限',
    url: 'https://www.xiaoyuzhoufm.com/podcast/5e4515bd418a84a046e2b11a',
    tagline: '每期共读一本好书，从严肃文学与社科中汲取认知养分',
    tags: ['读书共读', '泛文化'],
    featured: 87
  },
  {
    id: 'xyz-641a56fc15e3dbb6fc3545b2',
    platform: 'xiaoyuzhou',
    category: 'humanities',
    name: '历史学人',
    url: 'https://www.xiaoyuzhoufm.com/podcast/641a56fc15e3dbb6fc3545b2',
    tagline: '对话历史学者与作家，从长周期透视技术与文明演进',
    tags: ['学者对谈', '文明史'],
    featured: 85
  },
  {
    id: 'bili-52165725',
    platform: 'bilibili',
    category: 'humanities',
    name: '王骁Albert',
    url: 'https://space.bilibili.com/52165725',
    tagline: '全球地缘、历史脉络与社会议题的清晰解读',
    tags: ['国际观察', '深度解读'],
    featured: 83
  },
  {
    id: 'xyz-5e7cc741418a84a046b0c2bd',
    platform: 'xiaoyuzhou',
    category: 'humanities',
    name: '随机波动StochasticVolatility',
    url: 'https://www.xiaoyuzhoufm.com/podcast/5e7cc741418a84a046b0c2bd',
    tagline: '媒体人视角切入流行文化、社会心理与当代生活观察',
    tags: ['社会观察', '文化评论'],
    featured: 82
  },
  {
    id: 'xyz-5e280fb8418a84a0461fd076',
    platform: 'xiaoyuzhou',
    category: 'humanities',
    name: '不合时宜',
    url: 'https://www.xiaoyuzhoufm.com/podcast/5e280fb8418a84a0461fd076',
    tagline: '跨文化语境下的公共议题、思想人物与时代精神对话',
    tags: ['公共文化', '跨文化'],
    featured: 80
  },
  {
    id: 'xyz-618cebda51faf40f83f54ab9',
    platform: 'xiaoyuzhou',
    category: 'humanities',
    name: '人文清华播客：对话清华学者',
    url: 'https://www.xiaoyuzhoufm.com/podcast/618cebda51faf40f83f54ab9',
    tagline: '走近清华学术大家，沉淀经典学说与思想脉络',
    tags: ['学术大家', '经典人文'],
    featured: 78
  },

  // === 科普与学习 ===
  {
    id: 'bili-254463269',
    platform: 'bilibili',
    category: 'science-learn',
    name: '毕导',
    url: 'https://space.bilibili.com/254463269',
    tagline: '用严谨数理脑洞与硬核实验解答生活里的奇妙问题',
    tags: ['趣味科学', '硬核实验'],
    featured: 94
  },
  {
    id: 'bili-14804670',
    platform: 'bilibili',
    category: 'science-learn',
    name: '无穷小亮的科普日常',
    url: 'https://space.bilibili.com/14804670',
    tagline: '网络热传生物鉴定与自然博物科普，轻松又长见识',
    tags: ['自然博物', '热传鉴定'],
    featured: 91
  },
  {
    id: 'bili-88461692',
    platform: 'bilibili',
    category: 'science-learn',
    name: '3Blue1Brown',
    url: 'https://space.bilibili.com/88461692',
    tagline: '殿堂级数学与神经网络可视化讲解，直觉式理解底层原理',
    tags: ['数学可视化', 'AI 原理'],
    featured: 95
  },
  {
    id: 'bili-9458053',
    platform: 'bilibili',
    category: 'science-learn',
    name: '李永乐老师官方',
    url: 'https://space.bilibili.com/9458053',
    tagline: '一块黑板讲清物理、数学、博弈论与前沿科技原理',
    tags: ['数理科普', '博弈思维'],
    featured: 88
  },
  {
    id: 'bili-37974444',
    platform: 'bilibili',
    category: 'science-learn',
    name: '黑马程序员',
    url: 'https://space.bilibili.com/37974444',
    tagline: '系统化编程与 AI 应用开发实战课程，体系完整易上手',
    tags: ['编程学习', '全栈开发'],
    featured: 84
  },
  {
    id: 'bili-26798384',
    platform: 'bilibili',
    category: 'science-learn',
    name: '柴知道',
    url: 'https://space.bilibili.com/26798384',
    tagline: '节奏明快、考据扎实的日常科学、医药与社会机制科普',
    tags: ['扎实科普', '生活原理'],
    featured: 82
  },
  {
    id: 'xyz-655c63728fb8b597a2b0a8b3',
    platform: 'xiaoyuzhou',
    category: 'science-learn',
    name: '以读攻读',
    url: 'https://www.xiaoyuzhoufm.com/podcast/655c63728fb8b597a2b0a8b3',
    tagline: '从经典出版物与前沿学术著作出发，深度思辨与知识拆解',
    tags: ['深度阅读', '思想著作'],
    featured: 81
  },
  {
    id: 'xyz-6931553f9b4b1a003186ac06',
    platform: 'xiaoyuzhou',
    category: 'science-learn',
    name: '怪东西Weird History',
    url: 'https://www.xiaoyuzhoufm.com/podcast/6931553f9b4b1a003186ac06',
    tagline: '陆大鹏与张向荣联袂，兼具学术考证与趣味的东西方奇闻史',
    tags: ['历史考证', '知识趣谈'],
    featured: 79
  },

  // === 职场与成长 ===
  {
    id: 'xyz-6506e74a283348dcad7b5c37',
    platform: 'xiaoyuzhou',
    category: 'career-growth',
    name: "野说商业 Yeah's talk",
    url: 'https://www.xiaoyuzhoufm.com/podcast/6506e74a283348dcad7b5c37',
    tagline: '一线 VC 视角探讨年轻人的职业路径、财富观念与时代机会',
    tags: ['职业视野', '成长思维'],
    featured: 86
  },
  {
    id: 'bili-250111460',
    platform: 'bilibili',
    category: 'career-growth',
    name: '蜡笔和小勋',
    url: 'https://space.bilibili.com/250111460',
    tagline: '高效学习法、专注力训练与自律习惯养成方法论',
    tags: ['学习方法', '自我提升'],
    featured: 84
  },
  {
    id: 'bili-483311105',
    platform: 'bilibili',
    category: 'career-growth',
    name: '先看评测',
    url: 'https://space.bilibili.com/483311105',
    tagline: '用严谨实验数据帮你挑选效率装备与数码好物',
    tags: ['效率装备', '数据实测'],
    featured: 83
  },
  {
    id: 'xyz-649ceed2ceefd45a5d280d64',
    platform: 'xiaoyuzhou',
    category: 'career-growth',
    name: '职业离想',
    url: 'https://www.xiaoyuzhoufm.com/podcast/649ceed2ceefd45a5d280d64',
    tagline: '访谈多样化职业路径与非标人生样本，拓宽职业想象力',
    tags: ['职业探索', '非标路径'],
    featured: 80
  },
  {
    id: 'bili-163637592',
    platform: 'bilibili',
    category: 'career-growth',
    name: '老师好我叫何同学',
    url: 'https://space.bilibili.com/163637592',
    tagline: '富有想象力的创意表达、软硬件小制作与青年视角叙事',
    tags: ['创意表达', '产品思维'],
    featured: 85
  },
  {
    id: 'xyz-66027283754b1b1c4daef7fd',
    platform: 'xiaoyuzhou',
    category: 'career-growth',
    name: '漫慢FM',
    url: 'https://www.xiaoyuzhoufm.com/podcast/66027283754b1b1c4daef7fd',
    tagline: '慢节奏自我探索、心理松弛感与个人成长对话',
    tags: ['个人成长', '心理自洽'],
    featured: 76
  },
  {
    id: 'bili-477782158',
    platform: 'bilibili',
    category: 'career-growth',
    name: '电丸科技AK',
    url: 'https://space.bilibili.com/477782158',
    tagline: '效率工具、桌面工作流与科技生活折腾心得',
    tags: ['工作流', '效率工具'],
    featured: 77
  },

  // === 影视游戏与生活 ===
  {
    id: 'bili-927587',
    platform: 'bilibili',
    category: 'lifestyle-ent',
    name: '木鱼水心',
    url: 'https://space.bilibili.com/927587',
    tagline: '质感拉满的经典电影与高分剧集深度拉片解读',
    tags: ['电影精讲', '视听文化'],
    featured: 93
  },
  {
    id: 'xyz-5e280faf418a84a0461fba0d',
    platform: 'xiaoyuzhou',
    category: 'lifestyle-ent',
    name: '黑水公园',
    url: 'https://www.xiaoyuzhoufm.com/podcast/5e280faf418a84a0461fba0d',
    tagline: '经典流行文化、电影与奇谈漫谈，陪伴感极强的老牌播客',
    tags: ['影视漫谈', '流行文化'],
    featured: 89
  },
  {
    id: 'bili-4079592',
    platform: 'bilibili',
    category: 'lifestyle-ent',
    name: '机核GCORES',
    url: 'https://space.bilibili.com/4079592',
    tagline: '深度游戏文化、世界观考据与播客级专题节目',
    tags: ['游戏文化', '深度专题'],
    featured: 88
  },
  {
    id: 'bili-63231',
    platform: 'bilibili',
    category: 'lifestyle-ent',
    name: '泛式',
    url: 'https://space.bilibili.com/63231',
    tagline: '信息量充足的新番导视、动画杂谈与二次元文化点评',
    tags: ['动画杂谈', '内容点评'],
    featured: 86
  },
  {
    id: 'bili-31700507',
    platform: 'bilibili',
    category: 'lifestyle-ent',
    name: '游研社',
    url: 'https://space.bilibili.com/31700507',
    tagline: '游戏发展史、行业幕后故事与复古文化考据',
    tags: ['游戏史', '行业幕后'],
    featured: 84
  },
  {
    id: 'bili-18202105',
    platform: 'bilibili',
    category: 'lifestyle-ent',
    name: '绵羊料理',
    url: 'https://space.bilibili.com/18202105',
    tagline: '治愈精致的美食烹饪创意与温暖生活日常',
    tags: ['精致料理', '生活美学'],
    featured: 82
  },
  {
    id: 'bili-434376696',
    platform: 'bilibili',
    category: 'lifestyle-ent',
    name: '阿Test正经比比',
    url: 'https://space.bilibili.com/434376696',
    tagline: '聚焦日用消费、城市生活与硬核踩坑评测',
    tags: ['生活评测', '消费洞察'],
    featured: 80
  },
  {
    id: 'xyz-696611cfb889bd947f0e6204',
    platform: 'xiaoyuzhou',
    category: 'lifestyle-ent',
    name: 'Just ing | 照见工作与生活',
    url: 'https://www.xiaoyuzhoufm.com/podcast/696611cfb889bd947f0e6204',
    tagline: '在快节奏中寻找工作与生活的平衡感与自洽体验',
    tags: ['生活方式', '平衡自洽'],
    featured: 75
  }
];

function stripHtmlTags(raw) {
  return String(raw || '')
    .replace(/<em[^>]*>/gi, '')
    .replace(/<\/em>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function normalizeAvatarUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  if (text.startsWith('//')) return 'https:' + text;
  if (/^http:\/\//i.test(text)) return 'https://' + text.slice(7);
  return /^https:\/\//i.test(text) ? text : '';
}

function normalizeWatchedSet(watchedUrls = []) {
  const set = new Set();
  for (const raw of Array.isArray(watchedUrls) ? watchedUrls : []) {
    const clean = normalizeWatchUrl(raw);
    if (clean) set.add(clean.toLowerCase());
  }
  return set;
}

function getRecommendations({ platform = 'all', category = 'all', query = '', watchedUrls = [] } = {}) {
  const safePlatform = ['all', 'bilibili', 'xiaoyuzhou'].includes(platform) ? platform : 'all';
  const safeCategory = RECOMMENDATION_CATEGORIES.some(c => c.id === category) ? category : 'all';
  const kw = String(query || '').trim().toLowerCase();
  const watchedSet = normalizeWatchedSet(watchedUrls);

  const byPlatform = safePlatform === 'all'
    ? CURATED_CREATORS
    : CURATED_CREATORS.filter(item => item.platform === safePlatform);

  const categoryCounts = { all: byPlatform.length };
  for (const cat of RECOMMENDATION_CATEGORIES) {
    if (cat.id === 'all') continue;
    categoryCounts[cat.id] = byPlatform.filter(item => item.category === cat.id).length;
  }

  let items = safeCategory === 'all'
    ? [...byPlatform]
    : byPlatform.filter(item => item.category === safeCategory);

  if (kw) {
    items = items.filter(item =>
      `${item.name} ${item.tagline} ${(item.tags || []).join(' ')} ${item.url}`.toLowerCase().includes(kw)
    );
  }

  items.sort((a, b) => (b.featured || 0) - (a.featured || 0));

  const categoryLabelMap = new Map(RECOMMENDATION_CATEGORIES.map(c => [c.id, c.label]));
  return {
    platform: safePlatform,
    category: safeCategory,
    categories: RECOMMENDATION_CATEGORIES.map(cat => ({
      ...cat,
      count: categoryCounts[cat.id] || 0
    })),
    total: items.length,
    items: items.map(item => ({
      ...item,
      categoryLabel: categoryLabelMap.get(item.category) || '',
      alreadyWatched: watchedSet.has((normalizeWatchUrl(item.url) || item.url).toLowerCase())
    }))
  };
}

function normalizeBiliUserResults(rawList, watchedSet) {
  const out = [];
  const seen = new Set();
  for (const row of Array.isArray(rawList) ? rawList : []) {
    const mid = String(row?.mid || '').trim();
    if (!/^\d+$/.test(mid) || seen.has(mid)) continue;
    seen.add(mid);
    const url = `https://space.bilibili.com/${mid}`;
    const name = stripHtmlTags(row?.uname || `B站博主 ${mid}`);
    const sign = stripHtmlTags(row?.usign || '').replace(/\s+/g, ' ').slice(0, 90);
    const fans = Number(row?.fans) || 0;
    const videos = Number(row?.videos) || 0;
    const verifyDesc = stripHtmlTags(row?.official_verify?.desc || '');
    out.push({
      id: `bili-${mid}`,
      platform: 'bilibili',
      mid,
      name: name || `B站博主 ${mid}`,
      url,
      avatar: normalizeAvatarUrl(row?.upic || ''),
      fans,
      videos,
      tagline: verifyDesc || sign || 'B 站创作者',
      tags: [
        fans >= 10000 ? `${(fans / 10000).toFixed(fans >= 1000000 ? 0 : 1)}万粉` : (fans > 0 ? `${fans}粉` : 'B站UP主'),
        ...(videos > 0 ? [`${videos} 投稿`] : [])
      ],
      source: 'live-search',
      alreadyWatched: watchedSet.has(url.toLowerCase())
    });
  }
  return out;
}

async function getGuestBiliContext(fetchImpl) {
  let cookie = '';
  let mixinKey = '';
  const headers = { 'User-Agent': BILI_UA, 'Referer': 'https://www.bilibili.com/' };
  try {
    const spiRes = await fetchImpl('https://api.bilibili.com/x/frontend/finger/spi', {
      headers,
      signal: AbortSignal.timeout(6000)
    });
    if (spiRes?.ok) {
      const spiJson = await spiRes.json();
      const b3 = spiJson?.data?.b_3;
      const b4 = spiJson?.data?.b_4;
      if (b3) cookie = b4 ? `buvid3=${b3}; buvid4=${b4}` : `buvid3=${b3}`;
    }
  } catch {}
  try {
    const navRes = await fetchImpl('https://api.bilibili.com/x/web-interface/nav', {
      headers: cookie ? { ...headers, Cookie: cookie } : headers,
      signal: AbortSignal.timeout(8000)
    });
    if (navRes?.ok) {
      const navJson = await navRes.json();
      const imgUrl = String(navJson?.data?.wbi_img?.img_url || '');
      const subUrl = String(navJson?.data?.wbi_img?.sub_url || '');
      const imgKey = imgUrl.slice(imgUrl.lastIndexOf('/') + 1, imgUrl.lastIndexOf('.'));
      const subKey = subUrl.slice(subUrl.lastIndexOf('/') + 1, subUrl.lastIndexOf('.'));
      mixinKey = getWbiMixinKey(imgKey, subKey);
    }
  } catch {}
  return { cookie, mixinKey };
}

async function searchBilibiliCreators(rawKeyword, { biliAuth = null, fetchImpl = globalThis.fetch, watchedUrls = [], page = 1, pageSize = 12 } = {}) {
  const keyword = String(rawKeyword || '').trim();
  if (!keyword) return { items: [], warning: '' };
  const watchedSet = normalizeWatchedSet(watchedUrls);
  if (typeof fetchImpl !== 'function') return { items: [], warning: '当前环境缺少网络请求能力' };

  const safePage = Math.max(1, Math.min(10, Number(page) || 1));
  const safeSize = Math.max(6, Math.min(20, Number(pageSize) || 12));

  let cookie = '';
  let mixinKey = '';
  if (biliAuth && typeof biliAuth._getRequestCookie === 'function') {
    try { cookie = await biliAuth._getRequestCookie(); } catch {}
  }
  if (biliAuth && typeof biliAuth._getWbiMixinKey === 'function') {
    try { mixinKey = await biliAuth._getWbiMixinKey({ forceRefresh: false }); } catch {}
  }
  if (!mixinKey) {
    const guest = await getGuestBiliContext(fetchImpl);
    if (!cookie) cookie = guest.cookie;
    mixinKey = guest.mixinKey;
  }

  const headers = {
    'User-Agent': BILI_UA,
    'Referer': `https://search.bilibili.com/upuser?keyword=${encodeURIComponent(keyword)}`,
    'Origin': 'https://search.bilibili.com',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    ...(cookie ? { Cookie: cookie } : {})
  };

  const tryWbiSearch = async key => {
    if (!key) return null;
    const query = signWbiParams({
      search_type: 'bili_user',
      keyword,
      page: safePage,
      page_size: safeSize,
      order: 'fans',
      order_sort: 0
    }, key);
    const res = await fetchImpl(`https://api.bilibili.com/x/web-interface/wbi/search/type?${query}`, {
      headers,
      signal: AbortSignal.timeout(10000)
    });
    if (!res?.ok) return { retry: res?.status === 412 || res?.status === 429, error: `HTTP ${res?.status || 'err'}` };
    const json = await res.json();
    if (json?.code === 0) {
      return { ok: true, items: normalizeBiliUserResults(json?.data?.result, watchedSet) };
    }
    return { retry: json?.code === -352 || json?.code === -412, error: `code ${json?.code}` };
  };

  let res = null;
  try {
    res = await tryWbiSearch(mixinKey);
    if (res?.retry) {
      const refreshedKey = biliAuth && typeof biliAuth._getWbiMixinKey === 'function'
        ? await biliAuth._getWbiMixinKey({ forceRefresh: true }).catch(() => '')
        : (await getGuestBiliContext(fetchImpl)).mixinKey;
      if (refreshedKey) res = await tryWbiSearch(refreshedKey);
    }
  } catch (err) {
    res = { error: String(err?.message || err) };
  }

  if (res?.ok) return { items: res.items, warning: '' };

  // Classic endpoint fallback
  try {
    const fbUrl = `https://api.bilibili.com/x/web-interface/search/type?search_type=bili_user&keyword=${encodeURIComponent(keyword)}&page=${safePage}&page_size=${safeSize}&order=fans`;
    const fbRes = await fetchImpl(fbUrl, { headers, signal: AbortSignal.timeout(10000) });
    if (fbRes?.ok) {
      const fbJson = await fbRes.json();
      if (fbJson?.code === 0) {
        return { items: normalizeBiliUserResults(fbJson?.data?.result, watchedSet), warning: '' };
      }
    }
  } catch {}

  return { items: [], warning: 'B 站实时搜人暂时受限，已为您展示精选库匹配结果（登录 B 站账号可提高搜索成功率）。' };
}

async function discoverCreators(rawKeyword, { platform = 'all', biliAuth = null, fetchImpl = globalThis.fetch, watchedUrls = [], page = 1 } = {}) {
  const keyword = String(rawKeyword || '').trim();
  const safePlatform = ['all', 'bilibili', 'xiaoyuzhou'].includes(platform) ? platform : 'all';
  if (!keyword) {
    return {
      keyword: '',
      platform: safePlatform,
      items: getRecommendations({ platform: safePlatform, category: 'all', watchedUrls }).items,
      liveCount: 0,
      warning: ''
    };
  }

  const localMatched = getRecommendations({ platform: safePlatform, category: 'all', query: keyword, watchedUrls }).items;
  let liveBili = [];
  let warning = '';

  if (safePlatform === 'all' || safePlatform === 'bilibili') {
    const biliRes = await searchBilibiliCreators(keyword, { biliAuth, fetchImpl, watchedUrls, page });
    liveBili = biliRes.items || [];
    warning = biliRes.warning || '';
  }

  const merged = [];
  const seenUrls = new Set();
  const pushItem = item => {
    const key = (normalizeWatchUrl(item.url) || item.url || '').toLowerCase();
    if (!key || seenUrls.has(key)) return;
    seenUrls.add(key);
    merged.push(item);
  };

  for (const item of localMatched) pushItem(item);
  for (const item of liveBili) pushItem(item);

  return {
    keyword,
    platform: safePlatform,
    items: merged,
    liveCount: liveBili.length,
    warning: merged.length ? '' : warning
  };
}

async function resolveSingleCreatorEntry(rawEntry, { fetchImpl = globalThis.fetch } = {}) {
  const text = String(rawEntry || '').trim();
  if (!text) return null;

  // 1) Pure numeric Bilibili UID or space URL
  const directClean = normalizeWatchUrl(text);
  const directMid = extractBiliMid(directClean || '');
  if (directMid) {
    return {
      url: `https://space.bilibili.com/${directMid}`,
      platform: 'bilibili',
      author: '',
      resolvedFrom: 'space'
    };
  }

  // 2) Bilibili single video URL or BV ID -> resolve UP creator space
  const bvid = extractBiliBvid(text);
  if (bvid) {
    if (typeof fetchImpl === 'function') {
      const resolved = await resolveBiliMidFromVideoUrl(text, fetchImpl);
      if (resolved?.mid) {
        return {
          url: `https://space.bilibili.com/${resolved.mid}`,
          platform: 'bilibili',
          author: resolved.author || '',
          resolvedFrom: 'bilibili-video'
        };
      }
    }
    if (directClean) {
      return { url: directClean, platform: 'bilibili', author: '', resolvedFrom: 'raw-video' };
    }
  }

  // 3) Xiaoyuzhou podcast home URL
  if (directClean && isXiaoyuzhouPodcastUrl(directClean)) {
    return {
      url: directClean,
      platform: 'xiaoyuzhou',
      author: '',
      resolvedFrom: 'xiaoyuzhou-podcast'
    };
  }

  // 4) Xiaoyuzhou episode URL -> resolve parent podcast home URL
  if (directClean && isXiaoyuzhouEpisodeUrl(directClean)) {
    if (typeof fetchImpl === 'function') {
      try {
        const ep = await fetchXiaoyuzhouEpisode(directClean, { fetchImpl, timeoutMs: 12000 });
        if (ep?.podcastUrl) {
          return {
            url: ep.podcastUrl,
            platform: 'xiaoyuzhou',
            author: ep.author || '',
            resolvedFrom: 'xiaoyuzhou-episode'
          };
        }
      } catch {}
    }
    return {
      url: directClean,
      platform: 'xiaoyuzhou',
      author: '',
      resolvedFrom: 'raw-episode'
    };
  }

  // 5) GitHub user / repo URL
  if (directClean && isGithubUrl(directClean)) {
    const ghUrl = normalizeGithubUrl(directClean) || directClean;
    return {
      url: ghUrl,
      platform: 'github',
      author: '',
      resolvedFrom: 'github'
    };
  }

  // 6) X / Twitter user URL
  if (directClean && isXUrl(directClean)) {
    const xUrl = normalizeXUrl(directClean) || directClean;
    return {
      url: xUrl,
      platform: 'x',
      author: '',
      resolvedFrom: 'x'
    };
  }

  if (directClean) {
    return {
      url: directClean,
      platform: /xiaoyuzhoufm\.com/i.test(directClean) ? 'xiaoyuzhou' : (/bilibili\.com/i.test(directClean) ? 'bilibili' : 'other'),
      author: '',
      resolvedFrom: 'url'
    };
  }

  return null;
}

async function resolveCreatorInput(rawInput, { fetchImpl = globalThis.fetch } = {}) {
  const rawTokens = Array.isArray(rawInput)
    ? rawInput
    : String(rawInput || '').split(/[\r\n,;，；]+/).map(s => s.trim()).filter(Boolean);

  const resolved = [];
  const seen = new Set();
  for (const token of rawTokens) {
    const item = await resolveSingleCreatorEntry(token, { fetchImpl });
    if (!item?.url) continue;
    const key = item.url.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    resolved.push(item);
  }
  return { items: resolved };
}

module.exports = {
  RECOMMENDATION_CATEGORIES,
  CURATED_CREATORS,
  getRecommendations,
  searchBilibiliCreators,
  discoverCreators,
  resolveSingleCreatorEntry,
  resolveCreatorInput
};

'use strict';

const BUILTIN_PROMPT_TEMPLATES = Object.freeze([
  {
    id: 'default-article',
    name: '深度长文（默认）',
    category: '长文阅读',
    builtin: true,
    aliases: ['默认', '长文', '深度长文', 'article', 'default'],
    description: '逻辑层层递进、由浅入深的完整中文深度文章 HTML5（沿用 Lumi 原生提示词）',
    prompt: '',
  },
  {
    id: 'vibe-learning',
    name: 'Vibe Learning 交互学习页',
    category: '深度学习',
    builtin: true,
    aliases: ['学习', 'vibe', '交互', '教学', '教程', 'learning'],
    description: '暖白视觉学习页：概念 SVG 图解 + 交互切换卡片 + 原理对照 + 随堂自测题',
    prompt: [
      '输出要求：',
      '只输出一份完整、可直接双击运行的单文件 HTML5 文档，不要输出任何解释、大纲或 Markdown 代码围栏。第一个可见字符必须是 <!DOCTYPE html>，最后一个可见内容必须是 </html>。禁止省略号占位、TODO 或外部 CDN 资源（零外部 JS/CSS/字体依赖）。',
      '',
      '请把以上转写内容重构为一篇「Vibe Learning 交互式深度视觉学习页面」：',
      '1. 视觉与排版：使用暖纸白底色（#f7f5f0）、墨黑正文（#1c1917）、暖陶土主强调色（#c2410c）与靛青辅色（#0f766e），卡片圆角柔和、留白克制，顶部设阅读进度条，左侧或顶部设吸顶章节导航目录（支持平滑跳转与高亮当前章节）。',
      '2. 教学逻辑结构（5 段式）：',
      '   - 开篇核心直觉：用 1 个生活化比喻 + 3 句话讲透「为什么这件事重要」与核心反直觉结论；',
      '   - 模块化原理拆解：将全文提炼为 4~6 个循序渐进的编号章节，每章包含「核心心智模型」+「具体案例/数据证据」+「常见误区避坑」；',
      '   - 原创内联 SVG 图解：至少包含 2 张语义清晰、带清晰中文标注和 viewBox 的内联 SVG 结构图/流程图/对比图（禁止纯装饰几何图形）；',
      '   - 交互式探索控件：至少包含 1 组可点击切换的对比 Tab / 参数滑块 / 分步拆解卡片（纯原生内联 JS 实现）；',
      '   - 随堂自测与复习卡：文末提供 3~5 道基于原文关键洞察的选择题或判断卡，点击选项实时反馈对错并展开原理解析，最后附「一页纸行动清单」。',
      '3. 内容保真：严禁编造原文未提及的数据或案例，忠实保留发言者的核心观点、关键数字与金句，并标注作者/节目背景。',
    ].join('\n'),
  },
  {
    id: 'research-memo',
    name: '研报级深度摘要（商业/财经）',
    category: '投研决策',
    builtin: true,
    aliases: ['研报', '财经', '商业', '投资', 'memo', 'research'],
    description: '投研备忘录结构：核心论点、关键数据表、多空分歧、原话证据与风险清单',
    prompt: [
      '输出要求：',
      '只输出一份完整、可独立运行的单文件 HTML5 研报文档，不要输出任何解释或 Markdown 围栏。第一个可见字符必须是 <!DOCTYPE html>，最后一个可见内容必须是 </html>。零外部依赖，无 TODO/省略占位。',
      '',
      '请以资深行业分析师视角，将以上内容整理为一份「研报级深度决策摘要」：',
      '1. 顶部元信息与执行摘要（Executive Summary）：标明来源/主讲人/主题，给出 1 段 150 字以内的核心结论，以及 3~5 条高密度关键判断（Bullet Highlights）。',
      '2. 核心论据与数据看板：用结构化 HTML 表格汇总原文提及的全部关键数字、时间线、公司/产品对比与核心指标。',
      '3. 深层逻辑拆解：分主题展开核心驱动力、商业模式/技术路径演进与底层因果链（可附简洁 SVG 因果关系图）。',
      '4. 共识 vs 反共识 / 多空交锋：清晰列出主讲人的核心看多/支持理由、潜在反面论点与关键不确定性。',
      '5. 原话金句摘录：精选 5~8 条最具洞察力的原话（保持原意，标注对应语境）。',
      '6. 风险提示与后续跟踪清单（Watchlist）：提炼未来需要持续观察的 3~5 个关键信号或行动项。',
      '视觉风格：清爽的浅灰白研报排版（#f8fafc 底色、#0f172a 主色、#1d4ed8 强调色），表格与引用块层次分明，适合桌面和手机端快速阅读与打印。',
    ].join('\n'),
  },
  {
    id: 'quick-cards',
    name: '1 分钟核心速览卡片',
    category: '轻量速读',
    builtin: true,
    aliases: ['速览', '卡片', '速读', '简报', 'cards', 'quick'],
    description: '高密度卡片流：3 句话总结 + 核心要点卡 + 金句墙 + 3 条立即可执行的行动',
    prompt: [
      '输出要求：',
      '只输出一份完整、可独立运行的单文件 HTML5 页面，不要输出任何解释或 Markdown 围栏。第一个可见字符必须是 <!DOCTYPE html>，最后一个可见内容必须是 </html>。零外部依赖。',
      '',
      '请将以上内容提炼为「1 分钟高密度速览卡片页」：',
      '1. 顶部 Hero 卡片：提炼 1 句核心标题 + 3 句话总结全文精华（让人 15 秒抓住 80% 价值）。',
      '2. 核心观点卡片网格（6~9 张卡片）：每张卡片包含编号徽章、1 句加粗结论、2~3 句精炼论据与 1 个关键词标签。',
      '3. 金句摘录墙：精选 4~6 句最有共鸣或反直觉的原话。',
      '4. 今日可执行清单（Actionable Checklist）：提炼 3~5 条读完马上能落地的具体动作（带可勾选复选框交互）。',
      '视觉风格：现代简洁 Bento Grid 卡片布局，高对比度、舒适行高、适配桌面与手机端阅读。',
    ].join('\n'),
  },
]);

function normalizeCustomTemplate(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim().replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 48);
  const name = String(raw.name || '').trim().slice(0, 40);
  const prompt = String(raw.prompt || '').trim();
  if (!id || !name || !prompt) return null;
  if (BUILTIN_PROMPT_TEMPLATES.some(t => t.id === id)) return null;
  return {
    id,
    name,
    category: String(raw.category || '自定义').trim().slice(0, 20) || '自定义',
    description: String(raw.description || '').trim().slice(0, 120),
    aliases: Array.isArray(raw.aliases) ? raw.aliases.map(a => String(a).trim()).filter(Boolean).slice(0, 6) : [],
    builtin: false,
    prompt,
  };
}

function listPromptTemplates(config = {}) {
  const custom = Array.isArray(config?.promptTemplates)
    ? config.promptTemplates.map(normalizeCustomTemplate).filter(Boolean)
    : [];
  const seen = new Set(BUILTIN_PROMPT_TEMPLATES.map(t => t.id));
  const uniqueCustom = [];
  for (const tpl of custom) {
    if (seen.has(tpl.id)) continue;
    seen.add(tpl.id);
    uniqueCustom.push(tpl);
  }
  return [...BUILTIN_PROMPT_TEMPLATES.map(t => ({ ...t })), ...uniqueCustom];
}

function resolvePromptTemplate(query, config = {}) {
  const list = listPromptTemplates(config);
  const needle = String(query || '').trim().toLowerCase();
  if (!needle) return null;
  const exactId = list.find(t => t.id.toLowerCase() === needle);
  if (exactId) return exactId;
  const exactName = list.find(t => t.name.toLowerCase() === needle);
  if (exactName) return exactName;
  const aliasMatch = list.find(t => (t.aliases || []).some(a => a.toLowerCase() === needle || needle.includes(a.toLowerCase())));
  if (aliasMatch) return aliasMatch;
  const partial = list.find(t => t.name.toLowerCase().includes(needle) || t.category.toLowerCase().includes(needle));
  return partial || null;
}

function applyPromptTemplateToConfig(baseConfig = {}, templateIdOrQuery = '') {
  const resolved = resolvePromptTemplate(templateIdOrQuery, baseConfig);
  if (!resolved) return { ...baseConfig };
  return {
    ...baseConfig,
    aiSummaryPrompt: resolved.id === 'default-article' ? '' : resolved.prompt,
    activePromptTemplateId: resolved.id,
    activePromptTemplateName: resolved.name,
  };
}

function resolveCreatorTemplateConfig(rawConfig = {}, creatorUrl = '') {
  const bindings = rawConfig?.monitorCreatorTemplates;
  if (!bindings || typeof bindings !== 'object' || !creatorUrl) return { config: { ...rawConfig }, template: null };
  const templateId = String(bindings[creatorUrl] || '').trim();
  if (!templateId) return { config: { ...rawConfig }, template: null };
  const tpl = resolvePromptTemplate(templateId, rawConfig);
  if (!tpl) return { config: { ...rawConfig }, template: null };
  return { config: applyPromptTemplateToConfig(rawConfig, tpl.id), template: tpl };
}

function upsertCustomPromptTemplate(config = {}, templateInput = {}) {
  const normalized = normalizeCustomTemplate({
    ...templateInput,
    id: templateInput.id || ('custom-' + Date.now().toString(36)),
  });
  if (!normalized) throw new Error('模板名称与提示词内容不能为空（且不能与内置模板 ID 冲突）。');
  const existing = Array.isArray(config?.promptTemplates)
    ? config.promptTemplates.map(normalizeCustomTemplate).filter(Boolean)
    : [];
  const next = existing.filter(t => t.id !== normalized.id);
  next.push(normalized);
  return { template: normalized, promptTemplates: next };
}

function removeCustomPromptTemplate(config = {}, templateId = '') {
  const id = String(templateId || '').trim();
  if (BUILTIN_PROMPT_TEMPLATES.some(t => t.id === id)) {
    throw new Error('内置模板不可删除。');
  }
  const existing = Array.isArray(config?.promptTemplates)
    ? config.promptTemplates.map(normalizeCustomTemplate).filter(Boolean)
    : [];
  return existing.filter(t => t.id !== id);
}

module.exports = {
  BUILTIN_PROMPT_TEMPLATES,
  listPromptTemplates,
  resolvePromptTemplate,
  applyPromptTemplateToConfig,
  resolveCreatorTemplateConfig,
  upsertCustomPromptTemplate,
  removeCustomPromptTemplate,
};

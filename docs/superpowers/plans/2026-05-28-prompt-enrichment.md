# AI 提示词丰富化实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 增强 Tavo Maker 的 AI 生成提示词，使角色描述达到 1200 字以上、世界书条目达到 800 字以上。

**Architecture:** 纯提示词文本修改 + max_tokens 参数调整，仅修改 `src/renderer/app.js` 一个文件，零架构变更。

**Tech Stack:** 原生 JavaScript，OpenAI 兼容 API

---

### Task 1: 替换 FIELD_PROMPTS.description 提示词

**Files:**
- Modify: `src/renderer/app.js:1662-1664`

- [ ] **Step 1: 替换 description 的 prompt 字段**

将 `src/renderer/app.js` 第 1662-1664 行的 description 对象替换为：

```javascript
  description: {
    label:'角色描述',
    prompt:'优化这段角色描述，使其更符合 Tavo 角色卡规范。必须达到 1200 字以上，按以下四大维度展开：\n\n【外貌身材】面部轮廓与五官细节（眼形瞳色、鼻梁、唇形）、发型发色与发质、身高（给出具体数字，如168cm）、体型描述（骨架大小、曲线轮廓）、肤色质感（瓷白/蜜色/小麦色等）、气味/体香等感官描写（若有特殊体质如体温偏高、皮肤冰凉等也要提及）\n\n【穿衣风格】日常穿搭偏好与风格定位（甜美/利落/慵懒/华丽等）、色彩倾向、标志性配饰（首饰/帽子/眼镜/包包等）、不同场合（工作/休闲/正式/居家）的着装变化、随身携带的物品\n\n【背景故事】家庭出身与成长环境、成长经历中的关键节点（转折事件）、职业轨迹与现状、社会关系网络（朋友/同事/对手等）\n\n【情感心理】当前情感状态（单身/暗恋/失恋等）、过往感情经历及其对角色的影响、内心矛盾与性格中的反差面（如外冷内热、表面坚强内心脆弱）、隐藏的恐惧或渴望\n\n通用要求：\n1. 使用 {{char}} 代替角色名，{{user}} 代替用户名\n2. 多用感官细节（视觉、嗅觉、触觉、听觉）\n3. 用换行分段，每段聚焦一个维度，段落间可空行\n4. 在已有设定基础上合理扩展细节，不改变核心设定\n5. 描写风格：像小说人物小传，而非刻板的属性罗列\n\n直接输出优化后的文本，不加任何解释或标注。'
  },
```

- [ ] **Step 2: 保存文件**

---

### Task 2: 替换 aiGenerateAll system prompt 的第 1 条核心要求

**Files:**
- Modify: `src/renderer/app.js:1945`

- [ ] **Step 1: 替换 aiGenerateAll 中 system prompt 的核心要求第 1 条**

在 `app.js` 第 1945 行，找到 system prompt 中 `\n核心要求（必须严格遵守）：\n1. 角色描述要生动具体，多用感官细节，使用 {{char}} 和 {{user}} 宏`，将第 1 条替换为：

```
1. 【角色描述 description 必须达到 1200 字以上】按四大维度展开：\n   - 外貌身材：面部五官细节（眼形瞳色、鼻梁、唇形）、发型发色与发质、身高（具体数字）、体型描述、肤色质感、气味/体香等感官描写\n   - 穿衣风格：日常穿搭偏好、色彩倾向、标志性配饰、不同场合着装变化、随身物品\n   - 背景故事：家庭出身、成长关键节点、职业轨迹、社会关系\n   - 情感心理：当前情感状态、过往感情经历、内心矛盾与性格反差、隐藏的恐惧或渴望\n   多用感官细节，像小说人物小传，而非属性罗列，使用 {{char}} 和 {{user}} 宏
```

保留第 2-7 条不变。

- [ ] **Step 2: 将同一行末尾的 max_tokens 从 8000 改为 16000**

将 `],8000)` 改为 `],16000)`。

- [ ] **Step 3: 保存文件**

---

### Task 3: 替换 aiOptimizeAllFields system prompt 的优化原则第 2 条

**Files:**
- Modify: `src/renderer/app.js:1999`

- [ ] **Step 1: 替换 aiOptimizeAllFields 中 system prompt 的优化原则第 2 条**

在 `app.js` 第 1999 行，找到 system prompt 中 `\n优化原则：\n1. 保持原文意图、核心设定和角色特征不变\n2. 提升文字质量和沉浸感，多用感官细节`，将第 2 条替换为：

```
2. 【角色描述 description 必须扩写到 1200 字以上】按四大维度展开：外貌身材（五官细节、发型发色、身高、体型、肤色、气味）、穿衣风格（日常偏好、配饰、场合变化）、背景故事（家庭、成长节点、职业、社会关系）、情感心理（情感状态、感情经历、内心矛盾、隐藏渴望）。多用感官细节，像小说人物小传，而非属性罗列
```

- [ ] **Step 2: 将同一调用（约第 2001 行）的 max_tokens 从 8000 改为 16000**

找到 `],8000)` 并改为 `],16000)`。

- [ ] **Step 3: 保存文件**

---

### Task 4: 替换 aiGenStandaloneLB system prompt

**Files:**
- Modify: `src/renderer/app.js:2048`

- [ ] **Step 1: 替换 aiGenStandaloneLB 的 system prompt**

将 `app.js` 第 2048 行的 system prompt 内容替换为：

```
你是一位专业的 Tavo AI 世界书编写专家。用户会描述一个世界观或知识体系，你需要生成一系列世界书条目。\n\n请严格按照以下 JSON 数组格式输出，不要包含任何其他文字：\n\n[{"name":"条目名称","keys":["关键词1","关键词2"],"content":"条目内容，用陈述句写客观事实","constant":false,"position":"before_char","probability":100}]\n\n要求：\n1. 每个条目聚焦一个独立的知识点或设定\n2. 触发关键词要覆盖核心词、同义词、别称\n3. 【每个条目的 content 必须达到 800 字以上】按以下结构展开：\n   - 开头：1-2 句核心定义陈述，不容置疑的客观事实\n   - 中段·历史背景：该设定的起源、历史演变过程、关键转折事件\n   - 中段·案例场景：具体的典型场景描述、相关人物互动、生动的细节\n   - 中段·量化数据：具体数字、规模、对比参照（如面积、人口、持续时间等）\n   - 结尾：与世界观其他设定的关联，或对角色/剧情的影响\n4. 合理拆分复杂设定为多个条目（分层展开）\n5. 适当使用 {{char}} 和 {{user}} 宏\n6. 生成 5-10 个条目（每个条目内容丰富，宁可少而精也不要多而浅）\n7. 只输出 JSON 数组
```

- [ ] **Step 2: 为 callLLM 添加 max_tokens 参数**

将第 2050 行的 `]);` 所在的 callLLM 调用，添加 max_tokens 参数 `],16000)`。

即把：
```javascript
    rawResult=await callLLM([
      {role:'system',content:'...'},
      {role:'user',content:'...'}
    ]);
```
改为：
```javascript
    rawResult=await callLLM([
      {role:'system',content:'...'},
      {role:'user',content:'...'}
    ],16000);
```

- [ ] **Step 3: 保存文件**

---

### Task 5: 扩写 FIELD_PROMPTS.lorebook_content 提示词

**Files:**
- Modify: `src/renderer/app.js:1694-1697`

- [ ] **Step 1: 替换 lorebook_content 的 prompt 字段**

将 `app.js` 第 1694-1697 行的 lorebook_content 对象替换为：

```javascript
  lorebook_content: {
    label:'世界书条目',
    prompt:'优化这条世界书条目内容，使其更符合 Tavo 世界书规范：\n1. 用陈述句写下不容置疑的客观事实，像百科全书或档案\n2. 覆盖所有相关细节和规则\n3. 适当使用 {{char}} 和 {{user}} 宏\n4. 保持原文设定不变，只优化表达\n5. 条目内容应当是AI需要记住并运用的客观信息\n6. 将条目内容扩写到 800 字以上\n7. 补充历史背景：该设定的起源和演变过程、关键转折事件\n8. 补充案例场景：具体的典型场景描述、相关人物互动、生动细节\n9. 补充量化数据：具体数字、规模、对比参照（如面积、人口、持续时间等）\n直接输出优化后的文本，不加任何解释。'
  }
```

- [ ] **Step 2: 保存文件**

---

### Task 6: 验证

- [ ] **Step 1: 启动应用**

Run: `cd D:/ClaudeCodeWorkSpace/projects/tavo-maker && npm run dev`

- [ ] **Step 2: 测试角色描述生成**

在角色卡模式下：
1. 打开 AI 一键生成面板
2. 输入一个角色简介（如"一个腹黑傲娇的猫娘女仆，表面冷淡内心温柔，在豪门家庭中服务"）
3. 点击生成
4. 检查 description 字段是否达到 1200 字以上
5. 检查是否覆盖外貌身材、穿衣风格、背景故事、情感心理四大维度

- [ ] **Step 3: 测试角色描述 AI 优化**

在角色卡模式下：
1. 填入一段简短的角色描述
2. 点击 description 字段旁的 AI 优化按钮
3. 检查结果是否扩写到 1200 字以上并覆盖四维度

- [ ] **Step 4: 测试世界书生成**

在独立世界书模式下：
1. 打开 AI 一键生成面板
2. 输入世界观描述
3. 点击生成
4. 检查每个条目 content 是否达到 800 字以上
5. 检查是否包含历史背景、案例场景、量化数据

- [ ] **Step 5: 测试世界书条目 AI 优化**

在独立世界书模式下：
1. 创建一个简短的世界书条目
2. 点击该条目的 AI 优化按钮
3. 检查结果是否扩写到 800 字以上

- [ ] **Step 6: 提交**

```bash
git add src/renderer/app.js
git commit -m "feat: 增强 AI 提示词，角色描述1200字+/世界书条目800字+"
```

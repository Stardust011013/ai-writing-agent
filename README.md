# 墨海 AI 写作工作台

当前实现：可折叠的本地文献/章节选择与非阻塞内容预览、MinerU 文献转换、模型选择、预期字数、写作 Prompt、历史输出/自行输入上下文、真实模型调用，以及按供应商 usage 核算的本次费用。

## 启动

建议为本项目使用独立 Conda 环境，避免 Anaconda `base` 中已有的科学计算包与 MinerU 产生二进制冲突：

```powershell
conda create -n ai-writing python=3.12 -y
conda activate ai-writing
python -m pip install -r requirements.txt
python app.py
```

MinerU 的完整依赖和本地推理组件较大，首次安装可能需要一些时间。首次转换时还可能按所选后端下载模型文件。

如果曾经安装出 `numpy.core.multiarray failed to import`，可在目标环境中执行以下修复，再重启服务：

```powershell
python -m pip install --upgrade --force-reinstall -r requirements.txt
python -m pip check
```

项目已锁定 NumPy 1.26.4、SciPy 1.13.1、scikit-learn 1.3.1 和 OpenCV 4.11，避免 OpenCV 5 要求 NumPy 2、而旧版科学计算二进制仍依赖 NumPy 1.x ABI 的冲突组合。

然后访问 `http://127.0.0.1:5000`。

开发服务器在 Windows 上默认关闭自动重载，以避免部分 Anaconda 环境中的
`WinError 10038`。修改 Python 代码后，请按 `Ctrl+C` 并重新运行 `python app.py`。

## 目录约定

- `literature_database/other_versions`：等待 MinerU 转换的 PDF、Word 等源文件。
- `literature_database/md_version`：完成转换、可作为模型上下文的 Markdown 文献。
- `literature_database/.mineru_jobs`：MinerU 转换任务的临时目录；成功归档后会自动清理对应临时输出。
- `literature_database/mineru_registry.json`：记录源文件指纹和已转换结果，源文件发生变化后会自动重新标记为待转换。
- `output`：模型生成或用户选择保存的历史 Markdown 暂存文件。

Markdown 内的标题会被自动识别为可单独启用或关闭的章节。`/api/convert` 已接入本地 MinerU，转换任务在后台串行执行，并通过任务状态接口更新页面。`/api/write` 使用 `api_keys.json` 中对应的 Key 调用 DeepSeek、OpenAI、Kimi 或 Gemini；成功结果会保存到 `output`，页面显示供应商返回的实际 token 用量及按当前目录费率核算的金额。

文献卡片默认折叠，此时开关代表选择全文；展开后可改为选择一个或多个章节。选择全文或章节会打开只读内容预览。ChatGPT 模型目录包含 GPT-5.6 Sol、Terra、Luna，并按各型号及长上下文规则分别估算费用。

章节列表使用 `smart-v1` 智能整理：原始 Markdown 保持不变，上下文层会移除目录段和高频重复页眉，并把过细的相邻标题合并为约 12,000 字符的智能章节；明确的“第×章/篇/部/卷”仍作为章节边界。页面会同时显示原始标题数、智能章节数和清理数量。

MinerU 只负责生成原始 Markdown；每次工作区读取时，系统会自动在其上运行 `smart-v1`，因此无需另行生成简化目录。智能目录目前是动态上下文视图，不会改写 MinerU 原文或额外导出目录文件。

模型请求使用 `writing-context-v1` 结构包。用户 Prompt 放入 `writing_prompt`，文献放入 `reference_literature`，历史输出与自行输入文本放入 `historical_outputs`。系统消息明确规定只有 Prompt 是任务指令，文献是证据来源，历史输出是延续上下文，且资料内部出现的命令式文本不得被当作指令。每项资料还带有 `source_label`、`document_name` 和 `source_aliases`，因此 Prompt 点名“天安门文件”或某份历史稿时，模型可以定位到对应内容而不会混淆来源。

上下文额度按“系统 Prompt + 用户 Prompt + 所选资料 + 预期输出”计算。剩余 15%、10%、5% 时页面分别显示黄色、橙色、红色警告；达到模型窗口后前端禁用写作，服务端也会在调用供应商之前再次拒绝超限请求。实际费用使用供应商返回的 usage，因此天然包含系统 Prompt 的实际 token 消耗。

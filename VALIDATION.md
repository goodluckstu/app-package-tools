# 实际验证记录

日期：2026-12-03。历史 IPA 与源码副本验证运行了生产 CLI、项目现有 TypeScript 编译器及语法检查。后续直接改名、方法迁移、密钥提取及 APK 兼容扩展新增了临时项目／安装包集成测试，结果分别记录如下。

## 通用应用与工程目录改名

- 工程目录改为 `app-package-tools`，CLI 为 `app-package`，默认模板不要求 Cocos 源码。新增无需 JSON 的 `inspect --file`、`extract --file` 和 `compare --left --right`；配置 compare 也允许省略 project。
- `npm test` 共 24 项通过。新增普通 APK／IPA、Unity／Flutter 路径样例验证：保留普通 assets／res 路径，识别通用图片等资源，配置名 config.json 不触发 Cocos 解析，无脚本仍统计原生库并对比文件变化和代码段。
- 普通 IPA 无脚本时仍识别 Mach-O 加密标志；Mach-O32 的架构及代码段读取通过。未知加密不推测算法或 key。
- APK／IPA 解包结果逐文件与原归档字节比对通过；路径穿越、绝对路径、空路径、反斜杠、大小写冲突、文件／目录冲突、符号链接和大小上限均在写入前拒绝，原有输出目录不会覆盖。
- 普通 src TypeScript 项目无 .meta 和 comparison 可同步改名文件、类、name 属性及 start／update 方法，更新引用；迁移前后类型检查通过，回滚恢复。Cocos 生命周期保护继续通过原有测试。
- 本轮真实 Card／Cider IPA 回归：878／1790 个文件，17／16 份脚本，436／450 个 TS 模块，48 对可比代码段（25 对相同），两侧 keySource 均为 binary，覆盖问题为 0；临时报告已清理。
- 通用测试使用构造包，不代表已展开 DEX、Assets.car、Unity／Unreal 专有容器或任意加密资源；源码资源引用审计仍为 Cocos 专项。

## IPA／APK 全流程兼容及工具改名

- 工具统一命名为 App Package Tools，npm 包为 `app-package-tools`，CLI 为 `app-package`。`crypto-info --file ...` 自动按内容识别 IPA／APK；旧 `--ipa` 与新增 `--apk` 是输入别名。对比配置统一使用 `left/right.file`，兼容原有 ipa 字段及 apk 字段。
- 执行 `npm test`，Node 22.18.0／Python 3.9 下共 19 项集成测试通过。APK 样例覆盖 ELF32／ELF64、arm64／arm 双 ABI、缺少 section header 时的加载段字符串、GNU Build ID、UTF-8／UTF-16 字符池的二进制 AndroidManifest、脚本自动解码、UUID 和 KTX2 资源分类、原始包路径与 Cocos 逻辑路径，以及元数据／原生库损坏时的 coverage。
- 两个 APK 的脚本、UUID、资源、原生库 `.text` 对比通过；IPA 与 APK 的相同脚本／资源可匹配。特意构造 Mach-O／ELF 中字节一致的代码段，仍因格式不同标记为不可比，避免将跨平台原生库计作同代码。
- 使用 APK 对比结果驱动 `audit`，定位源项目未引用图片；生成并执行 shared 脚本文件／类名及 UUID 迁移，成功回滚；再生成并执行图片及 metadata 删除，成功回滚。另验证没有 JavaScript 的 APK 可执行比较和 keep-decoded。
- 重新对实际 Card／Cider IPA 执行自动提取和完整 compare：分别解码 17／16 份脚本、解析 436／450 个 TS 模块，48 对原生代码段可比，覆盖问题为 0。临时报告与解码文件验证后清理。
- APK 本次使用构造的测试包验证，未使用实际业务 APK，也未运行 Android 应用。APK 资产、DEX 与签名按静态文件分析；不解析 DEX 业务逻辑、不展开 resources.arsc、不合并 split APK 或 AAB／APKS。

## 此前从 IPA 二进制提取加密 key

- 新增 `crypto-info --ipa ...`，不依赖配置文件或源码项目。从主程序及按需扫描的 framework／其他 Mach-O 字符串段提取候选，使用实际 `.jsc` 试解验证，仅输出通过验证的 key；gzip／自定义头＋gzip 单独标记为压缩。
- 5 项新增集成测试覆盖主程序提取、framework 回退、多个 key、内嵌 ZIP、未命中与原生加密区间、扫描限额、普通压缩脚本、输出文件保护，以及无需配置 key 的两包比较。验证普通比较报告只保存密钥指纹，并覆盖带有控制字符的第三方压缩脚本。结合原有 8 项测试，`npm test` 共 13 项通过。
- 在实际 Card Coinage v1.0.1 debug 与 Cider Casino v1.1.0 debug IPA 上运行命令，分别从各自主程序提取到 1 个 key，算法均通过实际脚本验证为 XXTEA；两包也检测到自定义头＋gzip 的资源压缩。密钥明文未写入本记录。
- 从内存配置移除 `scriptKey`／`scriptKeyEnv` 后完整运行生产 compare：左／右分别解码 17／16 份脚本，解析 436／450 个 TS 模块，覆盖问题为 0；两包 `crypto.keySource` 均为 binary。报告与解码临时目录验证后已清理。
- 本次提取是静态字符串候选与脚本探针验证，不覆盖任意自定义加密、原生加密代码解密、拆分或运行时派生的密钥；未解决的情况输出 unknown／unresolved 或 coverage，不声称恢复所有资源的 key。

## 直接改名与方法迁移

执行 `npm test`，Node 22.18.0 下 8 项集成测试全部通过。测试使用自动清理的临时项目，没有对真实项目执行迁移。

- `init --kind rename` 生成不依赖 IPA 的配置；`rename --config ... --project ... --yes` 无需已有计划。验证配置目录和工作目录不同、项目路径含空格、命令行 project 覆盖配置中不存在的路径，以及 output 相对配置目录解析。
- 同次执行文件名／类名、属性和方法改名，验证 import alias、静态方法、普通与字符串下标调用、解构、keyof 与索引类型、自有继承和 super 引用。Cocos 注册名、序列化字段、两种事件绑定格式按组件归属同步，其他对象同名字段保持原值。
- Cocos 样例及带类型对象字面量／静态祖先方法样例在迁移前、后均通过 TypeScript 检查。Cocos 样例重复生成计划为 0 项文件操作，回滚后所有输入文件的内容与迁移前逐字节一致。
- 验证没有 `.meta` 和 comparison 的独立改名、`--dry-run` 不执行修改、缺少 `--yes` 时拒绝执行；验证方法按可见性配置、重载声明、接口与外部基类方法保护（包含静态方法）、生命周期保护，以及 `#method`／计算名称的跳过记录。
- 未分类的方法名字符串及 any 调用产生审阅项，直接执行在修改项目之前停止；显式传入 `--allow-review --yes` 后可重试。属性和方法的目标名称冲突会拒绝执行。
- 原有 `plan/apply` 的 identical 选择、服务端字段排除、快照漂移保护和执行记录仍通过集成验证。

本次没有运行 Creator 构建或游戏功能验收，也没有重新执行下述历史 IPA／真实源码副本验证。

## 原 IPA 对比

输入为用户提供的 Card Coinage v1.0.1 debug 与 Cider Casino v1.1.0 debug IPA。脚本密钥从环境变量提供，未写入配置、报告或 Git。

| 指标 | 实际结果 |
|---|---:|
| 左／右包文件 | 1017／1790 |
| 解码脚本文件 | 17／16 |
| 左／右 TS 模块 | 436／450 |
| 同名 TS | 359（左包 82.34%） |
| 同名同脚本 UUID | 358 |
| 同名且编译文本完全相同 | 53 |
| 左包游戏图片 | 309 |
| 相同图片命中文件／独立内容 | 41／40 |
| 可比的非空原生机器码段 | 48 对 |
| 相同原生机器码段 | 25 对：24 个 framework＋1 个通知扩展 |
| 解密／解析覆盖问题 | 0 |

原生对比采用同路径库与自动对应宿主，排除空代码段，没有修改 SDK、引擎或二进制。完整报告在交付目录的 `output/comparison/`。

## 规则与引用审计

- 前缀 `hsm_Hall_top`、中缀 `Hall_hsm_top`、后缀 `Hall_top_hsm` 均生成 `CardHallTop`。
- 无 hsm 的 `BuyinRateLogic` 可生成 `CardBuyinRateLogic`；已有 `CardHallTop` 保持不变。
- 用 Git 历史资源与本轮前期源码备份组成临时项目副本，复现原包 40 种相同图片的映射：4 项有预制引用、11 项只有配套依赖、24 项无本地引用、1 项未定位源文件。
- 23 张旧 setting 图片生成 46 项删除操作，副本执行及回滚成功。源 PNG 与包内优化 PNG 字节不同时，产生审阅项，需要 `--allow-review`。
- 对 invite 两张已有预制引用的图片生成删除计划，正确拒绝。
- 当前真实 Card 工作区审计为 40 项 `unmapped`：这些原包图片已不在当前源码中。工具未恢复图片、未修改真实项目；报告反映执行时的工作区状态，与历史副本分开。

## 迁移、恢复与类型检查

- 在临时历史项目副本上生成并执行迁移：468 份 TS 改名、359 个 UUID 更新、499 个符号变更，共 1045 项文件操作。
- 两份已核实的混淆生成组件通过具体 `opaqueClassStrings` 配置更新；一个日志类名字符串被保留并列为审阅项。
- 副本迁移前、后现有 TypeScript 6.0.3 `tsc --noEmit` 均退出 0，无诊断输出。
- 同一配置再次生成迁移计划：脚本、符号、文件操作与审阅项均为 0。
- 执行删除后再尝试旧迁移计划，因快照漂移正确拒绝，未执行迁移。恢复删除后迁移可正常执行。
- 成功回滚迁移及资源删除；回滚前检查执行后哈希和备份哈希，未覆盖后续变更。
- 当前真实 Card 项目生成迁移计划为 0 项文件操作，没有再次修改已独立的名称／UUID。
- 所有 ESM 源文件通过 `node --check`，Python worker 通过语法编译。
- Node 22.18.0 下完成副本迁移／类型检查／回滚；独立目录默认 Node 18.18.0 下重跑 compare、audit 和当前项目 plan，结果一致且 plan 为 0 项修改。

## v0.2 属性配置扩展

- 增加 `identical` 命令及 `identical-scripts.md`，列出原包 53 个完全相同的模块，并按历史脚本清单映射当前路径。
- 当前 Card 源码只生成属性计划：52 个原包脚本可映射，1 个引擎内置脚本未进入源项目范围；示例 l／s／b 规则命中 9 个字段，涉及 5 个 TS，没有执行真实项目 apply。
- 历史副本：Inbox 的 5 个 `@property` 改名，更新 2 个 TS 和 4 个 prefab，包含两份派生组件预制中继承的字段。迁移前后现有 `tsc --noEmit` 退出 0；再次生成计划为 0 项操作；回滚成功。
- 普通字段：历史副本 ErrorUpload 的 3 个静态字段改名，声明及访问一起更新，`tsc --noEmit` 退出 0，回滚成功。
- 接口保护：BuyinRebateM 的 reward／merchant_rate、InviteModel 的 reward 被列为 interface-contract 并跳过，接口声明未变。
- 校验 Creator 类型声明按项目 tsconfig 加载，避免以工具目录为基准解析相对类型路径。最终 Inbox 计划的六份输出内容与已通过类型检查、执行及回滚的内容哈希完全一致。
- 多 ccclass 的真实 Prompt 源文件可生成计划；UUID 只绑定 Component 派生类，普通序列化数据类按注册名区分。
- 对动态下标、反射、属性复制／序列化、不明确的 prefab override 和动画路径进行静态审阅提示；没有新建这些场景的测试代码或验收脚本。

## 按可见性配置属性命名

- `properties.byVisibility` 独立覆盖 public／private／protected 的规则、大小写、前后缀和启用状态；实际计划按 TS 访问修饰符识别，未标修饰符的字段按 public。两个属性 CSV 增加 visibility 列，继承链命名策略冲突整组跳过。
- 生产 CLI 预览：公开 `l_title → cardl_title`、私有 `data → _data`、保护 `itemData → itemData_`；已有对应前后缀不重复添加。
- 使用历史项目副本的 Inbox、ErrorUpload 和 BtnPrompt 源码生成 39 项属性改名、29 项文件操作（19 TS／10 prefab），其中私有 `itemData → _itemData` 的声明和引用同步，既有私有 `_data` 和保护 `orientation_` 保持不变。副本迁移前后现有 `tsc --noEmit` 均退出 0，重复计划为 0 项操作；回滚后扫描范围哈希与迁移前完全一致。
- 上述副本计划有 5 项动态或类型不明引用提示，已核对并仅在临时副本使用 allow-review 执行。没有验证真实游戏运行；保护属性添加后缀通过生产 CLI 预览验证，副本现有保护字段已带下划线，因此未发生保护字段改名。
- 当前 Card 最终配置启用以下服务端契约排除，只生成新计划：40 项属性改名，103 项契约属性跳过（102 项 server-contract、1 项引擎字段），16 项文件操作，15 项审阅提示（8 项类型不明引用、1 项动态访问、6 项无类型生成器 key）。真实项目未执行 apply，原有文件名和 UUID 配置保持不变。

## 服务端字段排除

- 已核对当前 CardSubActivityC.refreshData 通过 `model[key] = data[key]` 接收响应，RewardBack、Online、LimitOffer、ReserverFund 等模型包含服务端同名字段；本地配置通过 `serverContracts: [{ baseClasses: ["hsm_Model"], members: ["*"] }]` 保留所有模型字段，包括模型内的本地状态。
- `serverContracts` 支持 files／classes／baseClasses／members 通配符，命中继承字段时保留整条自有继承契约。计划 JSON 保存规则，skipped CSV 记录 server-contract、规则序号和命中类。
- 生产 CLI 在历史副本中同时选择 RewardBack、SubActivityM、Weekly、Jackpot、InboxItem 和 ErrorUpload：20 项模型字段排除，12 项其他属性改名，5 项文件操作（2 TS／3 prefab），无审阅提示。迁移前后现有 `tsc --noEmit` 退出 0；四份被排除模型源码哈希保持不变，重复计划为 0 项操作；回滚后的扫描范围哈希与迁移前完全一致。
- 仅按 WeeklyData 的文件、类和 `_path` 字段登记契约，但选择其基类 SubActivityM 生成计划：基类字段正确标记 server-contract，0 项修改，确认排除不能被继承链中的其他候选声明绕过。
- 实际服务端请求、返回键和远程配置未运行验收；任意非模型数据类仍需显式登记，不能将这组项目配置视为对全部网络语义的自动识别。旧计划不会因为配置更新而改变，需使用重新生成的计划。

## 验证边界

测试会构造并清理临时 IPA／APK 样例。没有重新打包或签名真实输入安装包、调用真实服务器、发布远程资源、修改 SDK 或对真实项目执行 apply。工具迁移后仍需由使用项目的现有检查、Creator 构建和实际功能验收确认。

本次没有逐一验证自定义 tsconfig alias、所有自定义加载器、任意字符串拼接、嵌套 prefab override、动画路径、编译资源类表、反射／解构的所有语法组合、不同 Creator 大版本、加密 App Store 二进制、进程强杀／断电恢复及所有错误分支。报告中的哈希与本地引用结果不代表运行入口或服务器配置已经验收。

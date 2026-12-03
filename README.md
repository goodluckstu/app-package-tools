# App Package Tools

APK／IPA 静态分析工具，支持普通 Android／iOS 应用，无需 Cocos 工程。提供元数据和文件清单、资源分类、解包、双包内容和原生代码段对比，以及已支持格式的加密信息识别。另支持普通 TypeScript 源码批量改名；Cocos UUID、序列化绑定和资源引用审计作为专项能力保留。

## 安装与入口

工程目录为 `app-package-tools`，npm 包为 `app-package-tools`，CLI 为 `app-package`。需要 Node.js 18.18 或以上、Python 3.9 或以上。TypeScript 6.0.3 用于源码符号及 JavaScript 模块解析。

```sh
cd /Volumes/T9/Doocuments/app-package-tools
npm ci --ignore-scripts
node cli.mjs help
```

也可以通过 `npm link` 使用 `app-package`。所有处理在本机完成，不执行安装包中的代码。

## 普通 APK／IPA：无需工程或 JSON

以下命令的输入均可为 APK 或 IPA，格式按包内容识别：

```sh
# 元数据、文件／图片／音视频／字体清单、哈希及原生库信息
node cli.mjs inspect --file "/path/to/app.apk" --out ./reports/app

# 按原始包内目录解包；输出目录必须尚不存在
node cli.mjs extract --file "/path/to/app.ipa" --out ./unpacked/app

# 对比两个 APK、两个 IPA，或 APK 与 IPA
node cli.mjs compare --left "/path/to/old.apk" --right "/path/to/new.apk" --out ./reports

# 从包内二进制识别受支持的加密信息和已验证 key
node cli.mjs crypto-info --file "/path/to/app.ipa"
```

`inspect` 输出 `report.md`、`inspection.json`、`files.csv`、`native.csv` 和 `coverage.csv`。`compare` 输出到 `<out>/comparison/`，包含同路径新增／缺少／变化、跨路径相同文件／资源、原生代码段及覆盖情况。`extract` 保留原始字节，不解密或重新签名；会拒绝路径穿越、符号链接、大小写重名、文件与目录冲突和超限内容。`inspect`、`extract`、`crypto-info` 兼容 `--ipa`／`--apk` 输入别名。

需要复用双包配置时：

```sh
node cli.mjs init --out config.local.json
# 编辑 comparison.left.file 和 comparison.right.file
node cli.mjs compare --config config.local.json
```

默认模板 [examples/config.example.json](examples/config.example.json) 无源码工程要求。配置内相对路径以配置文件目录为准，命令行路径以当前目录为准。`--out` 可覆盖比较报告根目录。默认单文件上限 256 MiB、总读取上限 2 GiB，可通过 `--max-file-bytes` 和 `--max-total-bytes` 调整。解析失败与超限条目记录在 coverage 中。

## 支持范围

| 能力 | IPA | APK |
|---|---|---|
| 元数据 | Info.plist | 文本或二进制 AndroidManifest.xml |
| 通用资源 | 图片、字体、音视频、文档及其他文件 | assets、res 下的资源及其他文件 |
| 文件比较 | 原始／已支持解封装内容 SHA-256，同路径差异 | 相同能力，包含 DEX、resources.arsc、签名文件 |
| 原生二进制 | Mach-O 32／64 位、通用二进制、UUID、加密标志、代码段 | ELF32／ELF64、多 ABI、GNU Build ID、代码段 |
| 解包 | 原始归档路径及字节 | 原始归档路径及字节 |
| Cocos 专项 | XXTEA 脚本、System.register、UUID 和资源路径表 | 相同格式能力 |

普通应用不依赖 `.jsc`、UUID 或 Cocos 配置；无脚本时仍可检查和比较。Unity、Unreal、Flutter、React Native 的名称来自路径线索，不代表已解析其业务逻辑。DEX、Assets.car、Unity／Unreal 等专有容器及不支持的加密内容按完整文件统计和比较，不展开内部对象。APK 的 Manifest 资源引用保留引用值；不展开 resources.arsc，不合并 split APK 或处理 AAB／APKS。

仅识别为 Cocos 的 APK 才将 `assets/assets/...` 规范化为 `assets/...`、`assets/src/...` 规范化为 `src/...`；普通 APK 保留原路径。`archivePath` 始终保留真实包内位置。IPA 分析主 App 目录，解包保留整个归档。

加密算法与 key 的静态恢复取决于实际实现。当前能验证 Cocos 标准 XXTEA 字符串 key，并识别 gzip 包装、ZIP 加密标记和 Mach-O 加密区间；任意 AES／自定义算法、DEX 中的 key、运行时派生 key 和 App Store 原生代码解密不保证支持。未恢复的情况输出 `unknown`／`unresolved`，没有受支持脚本时输出 `no-supported-scripts`，不表示资源一定未加密。

源码改名针对 TypeScript；Java／Kotlin／Swift／Objective-C 源码和 DEX 改名未实现。Cocos 的 UUID、预制绑定、`audit` 和资源删除需要对应 Cocos 源项目。可用 `init --kind cocos` 或 `init --kind cocos-rename` 生成专项模板，见 [examples/cocos.example.json](examples/cocos.example.json) 和 [examples/cocos-rename.example.json](examples/cocos-rename.example.json)。

## 按项目配置直接批量改名

`rename` 直接读取配置并修改指定项目，不需要先准备 `plan.json` 或对比安装包。文件名／类名、属性、方法的规则可以放在同一份配置里一起执行：

```sh
# 生成独立改名配置，然后按项目需要编辑规则和排除范围
node cli.mjs init --kind rename --out rename.local.json --project /path/to/project

# 可选：预览，不修改项目
node cli.mjs rename --config rename.local.json --project /path/to/project --dry-run

# 按当前配置直接修改
node cli.mjs rename --config rename.local.json --project /path/to/project --yes
```

完整模板见 [examples/rename.example.json](examples/rename.example.json)。其中 `migration.names` 控制文件名和类名，`migration.properties` 控制属性，`migration.methods` 控制方法；某组 `enabled: false` 可单独关闭。模板示例将 `hsm_Hero.ts`／`hsm_Hero` 改为 `AppHero.ts`／`AppHero`，公开属性 `score` 改为 `appScore`，公开方法 `tap` 改为 `appTap`，私有成员 `cache`／`helper` 改为 `_cache`／`_helper`。执行前按实际业务配置 `excludeMembers` 和服务端契约字段。

`--project` 优先于配置中的 project，按当前工作目录解析；不传时使用配置的 project。一份规则配置可用于不同项目。独立改名使用 `select: all` 或 `rules`，以及 `uuid.mode: keep`，不依赖对比结果；`shared`／`identical` 仍需要 comparison。保持 UUID 时允许普通 TS 文件没有 `.meta`；存在 `.meta` 时会随文件一起改名。普通 TS 模板默认扫描 `src/**/*.ts`，可用 `migration.include` 和 `migration.references` 指定其他源码及引用目录。Cocos 模板默认扫描 `assets/**/*.ts`。

工具会自动在配置的 output 下保存本次修改清单、内部计划和备份，返回 `file`、`summary`、`receipt`；`--out` 可指定一个尚不存在的记录目录。无需手动生成或传入计划。`--dry-run` 仅生成预览清单，不执行；执行需要 `--yes`。存在审阅项时会在修改项目之前停止并给出 `review.md` 路径，核实后可重新运行并加 `--allow-review --yes`。回滚使用返回的 receipt：

```sh
node cli.mjs rollback --receipt /path/to/transaction/receipt.json --yes
```

## 从 IPA／APK 获取加密算法与 key

直接指定安装包，无需项目目录或 JSON 配置：

```sh
node cli.mjs crypto-info --file "/path/to/app.ipa"
node cli.mjs crypto-info --file "/path/to/app.apk"

# 可选：保存包含 key 的结果
node cli.mjs crypto-info --file "/path/to/app.apk" --out crypto.local.json
```

输出 `packageType`、元数据以及区分加密和压缩的 `algorithms`。验证成功的 XXTEA key 位于 `keys[].key`，`effectiveKeyHex` 是 Cocos 实际使用的 16 字节密钥（不足补零，超长截断）。`evidence` 给出来源二进制、架构以及 Mach-O slice／ELF 文件内偏移；`validatedFiles` 列出已用该 key 解码验证的 `.jsc`，包括内嵌 ZIP 中的脚本。`--out` 的目标文件必须尚不存在。原有 `--ipa` 及新增的 `--apk` 是 `--file` 的别名，每次只能指定一个输入。

IPA 优先扫描主程序，再按需扫描 framework／其他 Mach-O；APK 优先扫描 Cocos／游戏 `.so`，优先 arm64，再扫描其他 ABI／原生库。通过真实脚本的 XXTEA 长度校验、UTF-8 和 JavaScript 标记验证候选 key。当前覆盖 Cocos 标准 XXTEA，以及 gzip／`04 04` 自定义头＋gzip 的压缩识别；gzip 不需要加密 key。原生加密区间不参与字符串提取。自定义算法、二进制形式的 key、Java／DEX 中的 key 或运行时拼接／派生的 key 可能显示 `unknown`／`unresolved`，不会把未验证的字符串当作密钥。

提取采用最多 3 个脚本探针，不代表已验证所有资源。默认探针最大 1 MiB、候选 key 最多 4096 个，并限制 XXTEA 试解工作量；结果的 `limits` 与 `coverage` 记录限额和未解决项。可按需要调整：

```sh
node cli.mjs crypto-info --file "/path/to/app.apk" \
  --max-key-candidates 8192 --max-probe-bytes 2097152 --max-key-work 24000000
```

## 1. 对比 IPA／APK

配置 `comparison.left.file` 为目标包、`right.file` 为参考包；可分别填写 IPA 或 APK。默认从各自原生二进制自动提取并验证 key，无需在 JSON 配置 key 或设置环境变量。APK 完整示例见 [examples/apk.example.json](examples/apk.example.json)：

```json
"comparison": {
  "left": { "file": "/path/to/target.apk" },
  "right": { "file": "/path/to/reference.apk" }
}
```

旧的 `comparison.left/right.ipa` 和 `comparison.left/right.apk` 也可使用；每一侧的 `file`／`ipa`／`apk` 只能填一个，实际格式按内容识别。

```sh
node cli.mjs compare --config config.local.json
```

旧的 `scriptKeyEnv`／`scriptKey` 仍可用作手动覆盖：提供非空值时优先使用。手动 key 通过 stdin 传给本地 Python，不进入子进程参数；自动提取的 key 在 Python 内直接使用。普通对比报告的 `left/right.crypto` 保存提取证据、验证范围及密钥指纹，不保存 key 明文；`crypto-info` 的终端输出和可选保存文件包含用户请求的 key。配置与输出文件默认限制为当前用户可读写。

默认会清理临时解密脚本；确需保存时使用 `--keep-decoded`，输出位于报告目录下的 `decoded-scripts`，后续再次保存到同一目录会拒绝覆盖。

输出在 `<output>/comparison/`：

| 文件 | 内容 |
|---|---|
| `report.md` | 人可读摘要、口径与覆盖缺口 |
| `comparison.json` | 完整清单、模块详情、UUID、哈希和机器码段信息 |
| `scripts.csv` | 同名 TS、同名同 UUID、编译文本完全相同、规范化执行体 |
| `shared-script-uuids.csv` | 跨名称的共同脚本 UUID |
| `exact-script-contents.csv` | 跨名称的相同编译模块文本 |
| `identical-scripts.md` | 相同模块的完整名称清单及当前源码路径映射 |
| `duplicate-files.csv` | 全部类别的原始／解封装内容相同文件 |
| `file-changes.csv` | 同路径文件相同、变化、右包新增与缺少 |
| `duplicate-resources.csv`、`duplicate-images.csv` | 通用资源／图片相同清单及逻辑路径 |
| `native.csv` | Mach-O／ELF 格式、UUID／Build ID、架构、加密状态及代码段对比 |
| `coverage.csv` | 解密、解析及限额导致的覆盖问题 |
| `left-files.csv`、`right-files.csv` | 两包文件清单 |

支持普通 ZIP IPA／APK、Cocos 随机头＋gzip、XXTEA `.jsc`、内嵌 ZIP 的脚本、`System.register` 模块、Cocos `cc.config.json`／`config.json` 路径表、32／64 位 Mach-O／fat 与 ELF32／ELF64。图片分类包含 PNG／JPEG／WebP、ASTC／PVR 及 Android 常见 KTX／KTX2／PKM／ETC／Basis。SDK 配对采用相同包内路径；IPA 宿主可执行文件自动对应；APK 各 ABI 的 `.so` 分别记录和比较。名字不同的库可配置：

```json
"nativePairs": {
  "lib/arm64-v8a/libtarget.so": "lib/arm64-v8a/libreference.so"
}
```

文件名重合、UUID 重合与内容相同分别统计。图片依据解封装后 SHA-256，不做像素相似判断，不展开 `Assets.car` 或图集内部切片；不同平台的重编码图片或 GPU 压缩格式不会因视觉相同而自动判定相同。编译模块文本相同包含注册信息；规范化执行体是辅助指标，不能当作通用代码相似度。空机器码段不计入相同；加密、不同架构或 Mach-O／ELF 格式不同不标为可比代码段；没有 `.text` 的 ELF 不声称已比较代码段。限额默认单文件 256 MiB、总读取 2 GiB；覆盖不足会明确列出，不能把部分结果当作全量。

## 2. 配置名称替换

以下包含 UUID、预制引用及审计的示例使用 `init --kind cocos --out config.local.json --project /path/to/cocos-project` 生成的配置；普通 TS 项目使用前文的 `--kind rename` 模板。已有配置可继续使用。

`migration.names.select` 决定哪些源脚本参与：

| 值 | 选择 |
|---|---|
| `shared` | 文件名与参考包 TS 模块重合，包括没有 hsm 的同名脚本 |
| `all` | `migration.include` 内所有自有 TS，适合全项目统一 Card 名称 |
| `rules` | 至少命中一条名称规则的 TS |

`names.enabled: false` 可单独迁移 UUID。默认 include 是 `assets/**/*.ts`；根据实际 SDK 目录补充 `migration.exclude`。内置排除缓存、构建、node_modules、Pods、framework、xcframework、常见 vendor／engine／native 目录和测试文件；执行层拒绝修改这些第三方／原生路径。目录名称无法识别所有 SDK，配置 include 时应限定项目自有脚本。项目自写的 SDK 接入 wrapper 与第三方 SDK 源码应分别配置；wrapper 导入被改名的业务脚本时，需要同步导入。

规则作用于不带 `.ts` 的名称，按顺序应用。每个规则支持 `match` 通配符或 `regex` 正则、`replace`、`ignoreCase`、`repeat`。通配符整串匹配，支持 `*`（不跨 `/`）、`**`（可跨 `/`）、`?`（单字符）；每个通配符按顺序产生一个 `$1`／`$2` 捕获。`**/` 可匹配零层目录。不支持 shell 的 `[]`／`{}` 语法，需要时使用正则。正则按自身锚点匹配，采用 JavaScript replacement 语义。

```json
"names": {
  "enabled": true,
  "select": "all",
  "rules": [
    { "match": "hsm_*", "replace": "$1", "repeat": true },
    { "match": "*_hsm_*", "replace": "$1_$2", "repeat": true },
    { "match": "*_hsm", "replace": "$1" }
  ],
  "case": "pascal",
  "prefix": "Card",
  "suffix": "",
  "dedupeAffixes": true
}
```

规则之后执行 `case`：`preserve` 原样、`pascal` 大驼峰、`camel` 小驼峰；分词符为下划线、横线、点和空格，原有单词内部大小写保留。最后添加 prefix／suffix，`dedupeAffixes` 默认避免重复添加。`.types.ts`、`.d.ts` 后缀保留。

```sh
node cli.mjs rule-preview --config config.local.json \
  --name hsm_Hall_top --name Hall_hsm_top --name Hall_top_hsm \
  --name BuyinRateLogic --name CardHallTop
```

以上前三个结果均为 `CardHallTop`，第四个为 `CardBuyinRateLogic`，第五个仍为 `CardHallTop`。预览展示名称转换本身；`select` 决定项目中哪些文件实际使用转换。

## 3. 生成与执行迁移

```sh
node cli.mjs plan --config config.local.json
# 查看返回目录中的 review.md、scripts.csv、symbols.csv、plan.json
node cli.mjs apply --plan /path/to/plan.json --yes
```

默认读取 `<output>/comparison/comparison.json`，可用 `--comparison` 指定；`--out` 指定新的计划目录。生成计划不修改项目。同名文件、符号／Cocos 注册名冲突、UUID 迁移所需的 metadata 缺失、重复 UUID 或语法错误会阻止生成。保持 UUID 时，缺少 `.meta` 的普通 TS 文件也可改名。

UUID 模式 `keep` 保持、`shared` 只替换与参考包重合的 UUID、`all` 为选定 include 内所有脚本生成 UUIDv5。名称和 UUID 的选择独立：`all` UUID 模式会覆盖 include 内脚本。派生依据是 namespace 和最终脚本路径，固定配置重复运行保持一致。支持 36 位、22／23 位 Cocos 压缩形式及子资源后缀；`.meta` 与预制／场景引用一起更新。引擎内置脚本不在源项目迁移范围。

迁移使用 TypeScript 符号解析同步自有声明与引用，保留显式 import alias、外部 SDK 导出和对象简写的旧属性 key。选中脚本的顶层 class 跟随转换；其他 interface／type／enum／function／variable 只有命中显式规则才改名。更新相对／`db://` 导入、模块扩展、项目 tsconfig aliases（转换为对应相对路径）、Cocos ccclass、常见字符串组件查找、按钮绑定和序列化类型。预制资源路径、业务注册 key、Cocos Node 名称不做全局字符串替换。

默认引用范围是 `assets/**`、`src/**`、`types/**/*.d.ts`、根目录 TS／JS、`game.d.ts`、`AGENTS.md`、`docs/**`、`tools` 内 mjs／cjs／json。可通过 `migration.references` 完整覆盖该列表，添加项目自己的运行入口或导入器；tsconfig 路径可用 `migration.tsconfig` 指定。Creator 项目依赖生成的 tsconfig／声明时，应先由 Creator 生成。历史 `tools/project_identity/**` 清单不重写；压缩 JSON 来源快照含旧路径会列为审阅项。

未知的类名字符串会写入 `reviewItems`。生成代码的混淆调用无法可靠识别时，可在核对真实注册用途后，将具体文件 glob 加入 `migration.opaqueClassStrings`；这会允许该范围内完整类名字符串替换。其余审阅项处理后重建计划，或明确审阅并使用 `apply --allow-review --yes`。该参数不绕过文件漂移或第三方路径保护。服务端注册名／UUID 和远程资源需要配套迁移、重建和发布，工具不请求服务器、不修改输入 IPA／APK。

## 3.1 脚本属性改名

`migration.properties` 复用文件／类名的名称规则，独立配置选择范围、通配符替换、大小写、前后缀。默认关闭；只生成计划时不会修改项目。

```json
"properties": {
  "enabled": true,
  "select": "identical",
  "serializedOnly": true,
  "members": ["l_*", "s_*", "b_*"],
  "rules": [
    { "match": "l_*", "replace": "card_label_$1" },
    { "match": "s_*", "replace": "card_sprite_$1" },
    { "match": "b_*", "replace": "card_button_$1" }
  ],
  "case": "camel",
  "prefix": "",
  "suffix": ""
}
```

上述规则：`l_add_name → cardLabelAddName`、`s_select → cardSpriteSelect`、`b_add → cardButtonAdd`。

| 配置 | 用途 |
|---|---|
| `select: identical` | 只选两包完整编译模块文本相同的目标脚本，跨模块名匹配也包含在内 |
| `select: shared` | 只选两包同名脚本 |
| `select: all` | 选择 property include 内所有自有 TS |
| `select: rules` | 选择范围内只改命中名称规则的属性 |
| `serializedOnly: true` | 只选 Cocos `@property` 字段／访问器，默认值 |
| `serializedOnly: false` | 包含普通类字段、静态字段及 get／set 访问器 |
| `include`／`exclude` | 在 migration.include 内进一步限制源文件 |
| `classes` | 类名 glob，默认 `["*"]` |
| `members`／`excludeMembers` | 属性名 glob，默认包含所有属性 |
| `serverContracts` | 按文件、类名、模型基类与字段 glob 保留服务端契约字段，优先于改名规则 |
| `rules`／`case`／`prefix`／`suffix`／`dedupeAffixes` | 与 names 相同的转换规则 |
| `byVisibility.public`／`private`／`protected` | 按 TS 访问修饰符覆盖命名规则；未写访问修饰符按 public |

只有属性改名时，将 `migration.names.enabled` 设为 false、`migration.uuid.mode` 设为 keep。属性配置不修改方法名、局部变量或参数名。TypeScript 的 `private field` 可以按规则修改；`#field` 和构造参数属性简写会列为 skipped，不自动改。

### 按可见性配置前后缀

公开属性加 `card`，私有属性加 `_` 前缀，保护属性加 `_` 后缀，均保留原名大小写：

```json
"properties": {
  "enabled": true,
  "select": "identical",
  "serializedOnly": false,
  "members": ["*"],
  "rules": [],
  "case": "preserve",
  "prefix": "",
  "suffix": "",
  "dedupeAffixes": true,
  "byVisibility": {
    "public": { "case": "preserve", "prefix": "card", "suffix": "" },
    "private": { "case": "preserve", "prefix": "_", "suffix": "" },
    "protected": { "case": "preserve", "prefix": "", "suffix": "_" }
  }
}
```

示例：公开 `l_title → cardl_title`，私有 `data → _data`，保护 `itemData → itemData_`。已有对应前后缀的名称保持不变。`preserve` 不移除原名中的下划线，也不把首字母改为大写；现有 `_data` 不代表 TS private，仍以访问修饰符为准。

每组支持 `enabled`、`rules`、`case`、`prefix`、`suffix`、`dedupeAffixes`，覆盖属性全局同名设置；`rules` 整组替换，不追加。未配置的组沿用全局规则。可设 `"protected": { "enabled": false }` 跳过保护属性；整体 `properties.enabled: false` 仍关闭属性迁移。旧配置不写 `byVisibility` 时行为保持一致。

```sh
node cli.mjs rule-preview --config properties.local.json --kind properties --visibility public --name l_title
node cli.mjs rule-preview --config properties.local.json --kind properties --visibility private --name data --name _data
node cli.mjs rule-preview --config properties.local.json --kind properties --visibility protected --name itemData --name itemData_
```

`--visibility` 默认 public，仅用于 properties 规则预览；实际计划从源码识别可见性。预览沿用原有行为，可在整体迁移关闭时查看转换结果；某个可见性组明确设为 `enabled: false` 时则显示不变。`properties.csv` 和 `skipped-properties.csv` 的 `visibility` 列记录实际分类。自有继承链中同一属性若因可见性不同得到不同名称，整组跳过并记录 `inherited-visibility-policy-conflict`，避免破坏基类／派生类访问。示例完整配置见 `examples/properties.example.json`。

### 保留服务端契约字段

`model[key] = data[key]`、`Object.assign(model, response)` 等按响应键赋值的模型必须保留字段名。即使能同步修改静态引用，服务端返回的键也不会随源码改名。接口字段声明保持原样；没有显式 implements 的数据类需要通过 `serverContracts` 登记。

在 `migration.properties` 中配置，下面会保留 `hsm_Model` 及全部派生类的所有字段（包含模型内的本地状态）：

```json
"serverContracts": [
  { "baseClasses": ["hsm_Model"], "members": ["*"] }
]
```

也可以只保留指定数据类或字段，规则支持以下选择器；同一条中的条件同时满足，多条规则任一命中即保留：

```json
"serverContracts": [
  {
    "files": ["assets/hall/activity/cash_back/*.ts"],
    "classes": ["CardRewardBackM"],
    "members": ["reward_extra_*"]
  }
]
```

| 选择器 | 匹配范围 |
|---|---|
| `files` | 项目相对路径 glob，省略时全部 |
| `classes` | 源码类名 glob，省略时全部 |
| `baseClasses` | 当前类或任意祖先类名 glob，包含外部类型声明中的基类；省略时不限制继承 |
| `members` | 字段／访问器名 glob，省略时全部 |

示例第二段是替代配置；若与第一段同时保留，模型全部字段仍会被第一条排除。这些规则只保留属性名，不影响文件名／UUID 的独立配置。需要保留同名字段在所有类中的名称，也可用已有 `excludeMembers`。

契约规则优先于可见性、前后缀和替换规则。命中派生类的继承字段时，同一属性在整条自有继承链中一起保留，避免只跳过声明却仍修改其他引用。计划的 `skipped-properties.csv` 记录 `reason: server-contract`、规则序号 `contractRule`（从 1 开始）和命中的 `contractClass`；`plan.json.details.propertyServerContracts` 保存生成时的规则。

工具不能仅靠字段名完整判断任意请求、响应、WebSocket 消息和服务器配置的语义。自定义数据类、动态反射、缓存和服务端注册字符串仍需登记、核对。`rule-preview` 只预览名称转换，不判断源码中的服务端契约。

修改配置后必须生成新计划；旧计划不会随配置变化而更新。原目录已存在时使用新目录，例如：

```sh
node cli.mjs plan --config properties.local.json --out output/plans/property-edit-server-safe
node cli.mjs apply --plan output/plans/property-edit-server-safe/plan.json --yes
```

审阅新目录的 `review.md` 后再执行；`--allow-review` 只允许执行已有计划，不会增加引用修复或排除服务端字段。

已经改过脚本文件名／UUID 时，用 `migration.scriptMappings` 指定历史迁移清单，路径相对 project，支持本工具 `plan.json.details.scripts` 和已有 `scripts` 清单（beforePath／previousPath → path）。选择脚本时依次尝试 UUID、原名称映射及 names 规则转换后的文件名。歧义会列为审阅项；引擎内置脚本没有项目源文件时标记 unmapped。

当前 Card 的示例配置使用：

```json
"scriptMappings": ["tools/project_identity/script-name-migration.json"]
```

```sh
node cli.mjs identical --config config.local.json
node cli.mjs rule-preview --config properties.local.json --kind properties --name l_add_name
node cli.mjs plan --config properties.local.json
# 核对 properties.csv、skipped-properties.csv、property-selection.csv 和 review.md
node cli.mjs apply --plan /path/to/plan.json --yes
```

`property-selection.csv` 记录进入检查范围的源脚本；`selected` 不表示一定修改。`willChange` 表示该 TS 实际有文件操作，`classProperties`／`matchedMembers`／`renamedProperties` 分别为类字段数、通过属性筛选的字段数和最终改名数；`reason` 说明没改的原因。可读说明见同目录的 `property-selection.md`。`properties.csv` 才是实际属性改名清单。

`serializedOnly: false` 只放开普通类字段，仍会受到 members 限制。要覆盖所有自有类字段，可将 properties 改为 `"members": ["*"], "serializedOnly": false, "rules": [], "case": "pascal", "prefix": "card"`，然后重新生成计划。固定加前缀使已有驼峰名称也能改变；接口／外部继承契约仍受保护。只有常量、枚举或函数的模块没有可改的类属性，此设置不会强行修改这些模块。

代码使用 TypeScript 属性符号更新声明、`this.field`／实例／静态访问、字符串下标、明确的 Reflect 操作、索引类型和带类型的对象 key／解构；对象解构会保留原本地变量名。自有继承链中的同一属性一起更新，派生组件的序列化字段也同步。外部基类同名属性、显式 implements 的接口契约、引擎字段及 serverContracts 命中的字段跳过，输出原因；不更改第三方 SDK、接口字段声明或 Node 名称的全局文本。

Cocos 序列化按组件脚本 UUID／注册名定位字段，更新 prefab／scene／anim 中对应组件 key，保留其他组件的同名 key；支持常规对象 JSON 和可识别的编译类属性表。同一脚本包含多个 ccclass 时，仅 Component 派生类使用脚本 UUID，其余序列化数据类按注册名匹配。本地可定位组件的 prefab override、可识别的动画 ComponentPath／PropertyPath 一起处理。

无法定位的嵌套 prefab override、未知动画路径、动态下标、any 接收者、动态属性复制／枚举／JSON 序列化，以及无法判定组件归属的导入器 key 会列为 reviewItems。需要核实后重建计划或使用 `--allow-review`；源项目外的远程预制和服务器配置仍需配套处理。属性改名改变声明及绑定，不改变业务算法，也不能据此认为业务代码已经不同。

## 3.2 方法改名

`migration.methods` 默认关闭，可与文件／类名、属性一起通过 `rename` 或 `plan/apply` 执行。例如：

```json
"methods": {
  "enabled": true,
  "select": "all",
  "classes": ["*"],
  "members": ["*"],
  "excludeMembers": ["sendToServer", "registerCallback"],
  "rules": [],
  "case": "pascal",
  "prefix": "card",
  "dedupeAffixes": true,
  "byVisibility": {
    "private": { "case": "preserve", "prefix": "_" },
    "protected": { "enabled": false }
  }
}
```

支持与 properties 相同的 `include`／`exclude`、`classes`、`members`／`excludeMembers`、名称规则、`byVisibility` 和 `serverContracts` 选择器。`select` 支持 `all`（默认）、`rules`、`shared`、`identical`；后两者需要对比结果。方法不使用 `serializedOnly`。

会同步方法声明、重载、静态调用、实例引用、可解析的字符串下标、带类型的解构与索引类型、自有继承链，以及可按组件注册名／UUID 定位的 Cocos `component/handler`、`_componentId/_handler` 事件绑定。构造器与语言契约、Cocos 组件的生命周期及引擎回调、外部基类和 implements 接口方法保留原名；普通 TS 类的 name／start／update 可以按规则改名；`#method` 与计算名称的方法跳过并记录。箭头函数字段属于 properties，普通函数、局部变量与参数不属于 methods。

动态调用、any 接收者、无法定位的事件绑定以及未分类的方法名字符串会列为审阅项。依赖服务器或自定义运行时按名称调用的方法应加入 `excludeMembers` 或契约选择器。输出 `methods.csv`、`skipped-methods.csv`、`method-selection.csv`，汇总同时记录在 `review.md` 和返回结果中。

```sh
node cli.mjs rule-preview --config rename.local.json --kind methods --name tap
node cli.mjs rule-preview --config rename.local.json --kind methods --visibility private --name helper
```

## 4. Cocos 相同资源引用与删除

```sh
node cli.mjs audit --config config.local.json
node cli.mjs delete-plan --config config.local.json --select 'assets/hall/setting/texture/old_*.png'
# 或在终端逐个回答 y / N
node cli.mjs delete-plan --config config.local.json --interactive
node cli.mjs apply --plan /path/to/deletion/plan.json --yes
```

审计目标是比较结果中左包的相同资源，对应当前 project。先按资源 UUID 定位，找不到时按内容 SHA，再按 `audit.bundleAliases` 将包名映射到 assets 下的目录。`audit.categories` 默认只审计图片，也可包含 `game-font`／`game-audio`。源文件已经删除、内容改动和无法映射都会如实显示；不会恢复资源。

输出 `<output>/audit/report.md`、`resources.csv`、`audit.json`。完整 JSON 包含直接引用、依赖链、消费者及入口提示：

| 状态 | 含义／删除行为 |
|---|---|
| `referenced` | 有预制／场景／代码引用，阻止删除 |
| `dynamic-review` | 路径模板可能命中，阻止删除 |
| `companion-only` | 只有 atlas／Spine／字体等配套依赖，阻止单独删图 |
| `no-local-reference` | 未找到本地引用，可明确选择生成删除计划 |
| `unmapped` | 当前项目未定位源文件，不能生成删除操作 |

同 UUID 的当前源文件可能已经换图，构建图片优化也可能重编码 PNG；`matchesPackageBytes` 只表示与原包字节是否一致，不代表像素是否一致。字节不同会在删除计划中列为审阅项，必须核实当前图片并使用 `--allow-review` 才能执行。删除计划必须有明确 selector 或交互选择，连同 `.meta` 删除；引用解析有缺口或存在重复 UUID 时阻止生成。`cleanup.select` 可保存常用选择列表。

引用检查覆盖 assets 中的 UUID、代码静态字符串与目录模板、预制／场景、metadata、Spine atlas 页面及同名骨架、fnt 页面。CCEffect 使用 UUID token 扫描。配套 atlas 不代表有运行入口，预制有引用也不代表功能已开放。任意字符串拼接、远程包、服务器配置和自定义加载器的语义无法完整静态推断；`filterUnused: false` 打进包也不能作为使用证明。明确选择删除前应结合项目功能核实这些边界。

## 5. 恢复与执行保护

执行前校验计划范围的完整文件快照、源哈希、目标冲突和 plan blob。项目有改动时拒绝旧计划，要求重新生成。不会重置 Git，也允许保留项目现有未提交改动；原来被 Git 忽略的本地脚本在改名后会补充对应 `.gitignore` 保护。

成功执行会返回 `transaction/receipt.json`，原文件位于旁边的 `before/`：

```sh
node cli.mjs rollback --receipt /path/to/transaction/receipt.json --yes
```

回滚前核对执行后文件未再次改变，避免覆盖后续工作。支持大小写改名与循环改名。每个文件写入采用临时文件替换，多文件操作不具备文件系统事务原子性；捕获执行异常时尝试从备份恢复。进程被强杀／断电等情况下，保留计划与 transaction 目录，依据 receipt 和备份恢复。不要将包含本地源码或配置的计划／备份提交到工具仓库。

## 验证范围

历史验证使用了实际 Card／Cider IPA 和源码副本。直接改名、方法迁移、IPA／APK key 提取、同平台及跨平台对比、APK 对比结果驱动的资源审计、脚本迁移、删除及回滚由 `npm test` 中的临时项目／安装包集成测试验证。具体执行结果及实际 IPA 回归见 [VALIDATION.md](VALIDATION.md)。源项目迁移后仍需要通过项目原有类型检查、Creator 构建和实际功能验证；修改名称／UUID 不会改变相同业务代码的内容或游戏功能。

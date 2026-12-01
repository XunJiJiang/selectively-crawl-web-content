type AxiosRequestConfig = import('axios').AxiosRequestConfig;

namespace SCWC {
  export type IPluginHandler = import('../types/plugin-process.d.ts').ProcessPluginHandler;
  export type IProcessPluginHandler = import('../types/plugin-process.d.ts').ProcessPluginHandler;
  export type TProcessRequestContext = import('../types/plugin-process.d.ts').ProcessRequestContext;
  export type TProcessApi = import('../types/plugin-process.d.ts').ProcessApi;
  export type TProcessResource = import('../types/plugin-process.d.ts').ProcessResource;
  export type TResourceResponse = import('../types/plugin-process.d.ts').ResourceResponse;
  export type TProcessWebSocketContext =
    import('../types/plugin-process.d.ts').ProcessSocketContext;
  export type TProcessAddApi = (...apis: TProcessApi[]) => void;
  /** Public plugin types default to the serializable v2 contract. */
  export type TPluginRequestContext = TProcessRequestContext;
  export type TPluginApi = TProcessApi;
  export type TPluginResource = TProcessResource;
  export type TPluginAddApi = TProcessAddApi;
  export type TPluginApiFn = (tools: { add: TPluginAddApi }) => void;
  export type TPluginWebSocketContext = TProcessWebSocketContext;
  export type TPluginWebSocket = import('../types/plugin-process.d.ts').ProcessSocket;
  export type TPluginWebSocketAdd = (...channels: TPluginWebSocket[]) => void;
  export type TPluginWebSocketFn = (tools: { add: TPluginWebSocketAdd }) => void;
  export type TCreateRetryGet<
    RES,
    A extends AxiosRequestConfig = AxiosRequestConfig,
  > = import('../types/axios.d.ts').TCreateRetryGet<RES, A>;

  /** 插件缓存支持的数据类型。 */
  export type TPluginCacheableData = import('../types/cache.d.ts').TPluginCacheableData;

  /** 已由主服务绑定插件命名空间的缓存控制器。 */
  export type IPluginCache = import('../types/cache.d.ts').IPluginCache;

  /**
   * 插件加载时的上下文对象
   * 提供一些工具函数供插件使用
   * 允许插件长期持有该对象并在需要时调用其中的函数
   */
  export interface ILoadContext {
    /** 可长期持有；向已连接的网站脚本或扩展主动发送通知。 */
    notifications: import('../../shared/site-notifications.ts').SiteNotifications;
    /** 可长期持有的工作台通知与任务控制器工厂。 */
    workbench: {
      logger: import('../types/notifications.d.ts').NotificationLogger;
      tasks: import('../types/notifications.d.ts').TaskManager;
      ui: import('../../shared/declarative-ui.ts').PluginUI;
    };
    /** 持久配置，仅接受字符串；宿主已绑定当前插件目录命名空间。 */
    config: import('../types/plugin-config.d.ts').PluginConfig;
    tasks?: import('../types/task.d.ts').TaskReporter;
    signal?: AbortSignal;
    createRetryGet<RES, A extends AxiosRequestConfig = AxiosRequestConfig>(
      ...args: Parameters<TCreateRetryGet<RES, A>>
    ): ReturnType<TCreateRetryGet<RES, A>>;
    /**
     * 插件独享命名空间的缓存控制器。
     * 命名空间由主服务管理，插件传入的键无法访问其他插件或主服务的缓存。
     */
    cache: IPluginCache;
    LimitPromise: import('../types/axios.d.ts').TLimitPromise;
  }

  /**
   * 插件卸载时的上下文对象
   * 提供一些工具函数供插件使用
   * 允许插件长期持有该对象并在需要时调用其中的函数
   */
  export interface IUnloadContext {
    isRestart: boolean;
  }

  export type TRetryGet<
    RES,
    A extends AxiosRequestConfig = AxiosRequestConfig<unknown>,
  > = import('../types/axios.d.ts').TRetryGet<RES, A>;

  export type TCommandExecute = import('../types/command.d.ts').TCommandExecute;
  export type TCommandOption = import('../types/command.d.ts').TCommandOption;
  export type TSubCommand = import('../types/command.d.ts').TSubCommand;
  export type TCommandComplete = import('../types/command.d.ts').TCommandComplete;
  export type CommandCompletionCache = import('../types/command.d.ts').CommandCompletionCache;

  export type TScriptConfigV2 = import('../../shared/script-ui.ts').ScriptConfigV2;
  export type TScriptContext = import('../../shared/script-ui.ts').ScriptContext;
  export interface TDataItem {
    label: string;
    value: string;
    images: string[]; // 图片数据，dataURL
  }

  export interface TPluginItem {
    type: 'button' | 'toggle' | 'select' | 'input:text' | 'input:number' | 'checkbox';
    label: string;
    // TODO: 检查这个通道是否会在用户界面显示. 如果不显示, 则可以修改为非必填项, 并生成唯一的通道名称
    channel: string;
    //插件配置
    options?: {
      // 是否限制必须在能获取全部页面抓取元素时才允许触发插件项, 默认为 true
      requireFullContent?: boolean;
      // 需要携带的其他插件控制器的值
      // 控制器通道名称列表
      relatedChannel?: string[];
      // 是否需要在值更改后自动触发插件项, 默认为 false. 对 button 类型的控制器无效
      autoTrigger?: boolean;
      // 默认值, toggle: boolean, select: 选项值(string | number | boolean), input:text: string, input:number: number, checkbox: boolean
      defaultValue?: string | number | boolean | null;
      // 当 type 为 select 时, 可选项列表
      options?: {
        label: string;
        value: string | number;
      }[];
    };
    /**
     * 插件项触发时的回调函数
     * @param logger
     * @param context
     * @returns
     */
    trigger: (
      logger: SCWC.TLogger,
      context: {
        version?: 'v1';
        tasks?: import('../types/task.d.ts').TaskReporter;
        signal?: AbortSignal;
        /** 捕获的数据 */
        data: TDataItem[];
        /** 当前控制器的值. button 类型的控制器值只能为 null */
        value: string | number | boolean | null;
        /** 相关控制器的值 */
        relatedValues: Record<string, string | number | boolean | null>;
        site: {
          url: string;
          rootUrl: string;
          origin: string;
          pathname: string;
          host: string;
          hostname: string;
        };
      },
    ) =>
      | {
          type: 'notification';
          data: {
            type: 'success' | 'error' | 'warn' | 'info';
            message: string;
            scope?: import('../../shared/site-notifications.ts').NotificationScope;
          };
        }
      | Promise<{
          type: 'notification';
          data: {
            type: 'success' | 'error' | 'warn' | 'info';
            message: string;
            scope?: import('../../shared/site-notifications.ts').NotificationScope;
          };
        }>;
  }

  export type THostedPluginRequestContext = {
    req: import('express').Request;
    res: import('express').Response;
  };

  export type THostedPluginApi = {
    method: 'GET' | 'POST' | 'PUT' | 'DELETE';
    path: string;
    handler: (data: unknown, context: THostedPluginRequestContext) => unknown | Promise<unknown>;
  };
  export type THostedPluginResource = {
    method?: 'GET';
    path: string;
    handler: (data: unknown, context: THostedPluginRequestContext) => void | Promise<void>;
  };
  export type THostedPluginWebSocketContext = {
    /** Workbench page identity from the authenticated page session, when available. */
    workbenchPage?: { workspaceId: string; tabId: string };
    req: import('node:http').IncomingMessage;
    socket: import('ws').WebSocket;
    channel: string;
    query: URLSearchParams;
    clients: ReadonlySet<import('ws').WebSocket>;
    send: (data: unknown) => void;
    broadcast: (data: unknown, excludeSelf?: boolean) => void;
    close: (code?: number, reason?: string) => void;
  };
  export type THostedPluginWebSocket = {
    /** 通道名将挂载在 /web/websocket/plugin/<safeId>/<path>。 */
    path: string;
    onConnect?: (
      context: THostedPluginWebSocketContext,
    ) => void | (() => void) | Promise<void | (() => void)>;
    onMessage?: (
      data: string | Buffer,
      context: THostedPluginWebSocketContext,
    ) => void | Promise<void>;
    onClose?: (context: THostedPluginWebSocketContext) => void | Promise<void>;
  };
  export type THostedPluginWebSocketAdd = (...channels: THostedPluginWebSocket[]) => void;
  export type THostedPluginWebSocketFn = (tools: { add: THostedPluginWebSocketAdd }) => void;
  export type THostedPluginAddApi = (...apis: THostedPluginApi[]) => void;
  // export type TPluginRemoveApi = (path: string) => void;
  export type THostedPluginApiFn = (tools: {
    add: THostedPluginAddApi /* remove: TPluginRemoveApi */;
  }) => void;

  export type TCreatePluginItem = (
    logger: TLogger,
    context: {
      tasks?: import('../types/task.d.ts').TaskReporter;
      signal?: AbortSignal;
      site: {
        url: string;
        rootUrl: string;
        origin: string;
        pathname: string;
        host: string;
        hostname: string;
      };
    },
  ) => TPluginItem[] | Promise<TPluginItem[]>;

  export type TLogger = import('../types/log.d.ts').TLogger;
  export type TaskReporter = import('../types/task.d.ts').TaskReporter;
  export type TaskManager = import('../types/notifications.d.ts').TaskManager;
  export type TaskController = import('../types/notifications.d.ts').TaskController;
  export type NotificationLogger = import('../types/notifications.d.ts').NotificationLogger;
  export type NotificationController = import('../types/notifications.d.ts').NotificationController;
  export type SiteNotifications = import('../../shared/site-notifications.ts').SiteNotifications;
  export type SiteNotificationOptions =
    import('../../shared/site-notifications.ts').SiteNotificationOptions;
  export type NotificationScope = import('../../shared/site-notifications.ts').NotificationScope;
  export type PluginLogger = import('../types/task.d.ts').PluginLogger;
  export type InvocationContext = import('../types/task.d.ts').InvocationContext;
  export type InvocationInputError = import('../common/interaction.ts').InvocationInputError;
  export type InputResult<T> = import('../types/task.d.ts').InputResult<T>;

  export interface TScriptConfigV1 {
    version?: 'v1';
    title: string;
    description?: string;
    /** 默认检测 pathname 变化；由插件声明，用户脚本中不可编辑。空字符串忽略同站 URL 变化。 */
    refreshRule?: string;
    /** 按 linkWith 同样的匹配语法选择网站规则，首个命中生效。 */
    refreshRules?: { sites: string[]; rule: string }[];
    controls: TPluginItem[] | TCreatePluginItem;
    // TODO: 支持一些钩子函数, 例如: 某网站启动、加载插件配置、调用插件项等
  }

  /** Core-generated adapter. Plugins implement IPluginHandler instead. */
  export interface IHostedPluginHandler {
    /** Core process proxy; plugin functions remain in their host. */
    scriptUI?: {
      render(
        context: import('../../shared/script-ui.ts').ScriptContext,
      ): Promise<import('../../shared/script-ui.ts').ScriptUIModel>;
      event(
        request: import('../../shared/script-ui.ts').ScriptUIEvent,
        context: import('../../shared/script-ui.ts').ScriptContext,
      ): Promise<import('../../shared/script-ui.ts').ScriptUIResult>;
    };
    name?: string;
    title?: string;
    description?: string;
    configuration?: {
      definitions?: import('../types/plugin-config.d.ts').ConfigDefinition[];
      normalize?: (
        values: Record<string, string>,
      ) => Record<string, string> | Promise<Record<string, string>>;
      validate?: (values: Record<string, string>) => true | string | Promise<true | string>;
      onChange?: (
        change: import('../types/plugin-config.d.ts').ConfigChange,
      ) => void | Promise<void>;
    };
    onLoad?: (logger: TLogger, context: ILoadContext) => Promise<void> | void;
    // TODO: 修改名称
    onRequest: (
      context: {
        tasks?: import('../types/task.d.ts').TaskReporter;
        signal?: AbortSignal;
        utils: {
          strValidation: (str: string) => string;
          convertToCN: (str: string) => string;
          fetchImage: (url: string) => Promise<Buffer | null>;
          /**
           * 保存原始请求数据
           * 将数据内容追加保存到指定目录下的data.json文件中
           * 如果数据中包括图片数据（dataURL）, 则直接调用writeDataURL函数将其转换为图片文件并保存到指定目录下的images目录中
           * @param path 数据保存目录
           * @param data 要保存的数据, 支持保存允许转换为 json 的任意数据类型。如果是 DataItem[], 会自动处理其中的图片数据（dataURL）并将其转换为图片文件,  data.json 中只保存图片文件路径。
           * @returns
           */
          writeData: <D>(path: string, data: D) => Promise<false | { data: D }>;
          /**
           * 处理 dataURL
           * 将其转换为图片文件并保存到指定目录
           * @param dataUrl base64编码的dataURL字符串
           * @param filePath 保存目录或生成保存目录以及文件名的函数
           * 如果是字符串, 则作为保存目录, 文件名自动生成为 YYYYMMDDHHmmss_uuid.ext
           * 如果是函数, 接收一个对象参数, 包含以下字段:
           * - fullname: 完整文件名, 包含扩展名
           * - filename: 不包含扩展名的文件名
           * - ext: 文件扩展名
           * - datePrefix: 日期前缀, 格式为 YYYYMMDDHHmmss
           * - 返回值为最终保存的文件路径
           * @returns 如果成功, 返回保存的文件路径; 如果失败, 返回 false
           */
          writeDataURL: (
            dataUrl: string,
            filePath:
              | string
              | ((props: {
                  fullname: string;
                  filename: string;
                  ext: string;
                  datePrefix: string;
                }) => string),
          ) => Promise<string | false>;
        };
        data: TDataItem[];
        site: {
          url: string;
          rootUrl: string;
          origin: string;
          pathname: string;
          // TODO: 这里也把 host 和 hostname 传过去
        };
      },
      logger: TLogger & {
        toWeb: (info: string, type?: 'success' | 'error' | 'warn' | 'info') => void;
      },
    ) => void | Promise<void>;
    onUnload?: (logger: TLogger, context: IUnloadContext) => Promise<void> | void;
    pluginConfig?: {
      command?: {
        execute?: TCommandExecute;
        description?: string;
        subCommands?: TSubCommand[];
        options?: TCommandOption[];
        exampleUsage?: string;
        complete?: TCommandComplete;
      };
      scripts?:
        | TScriptConfigV1
        | Omit<
            import('../../shared/script-ui.ts').ScriptConfigV2,
            'content' | 'components' | 'handlers'
          >;
    };
    // ui 相关的配置项
    ui?: {
      entry: string; // 入口 html, 绝对路径或相对于当前插件目录的路径
      html?: () => string | Promise<string>; // 独立进程的 HTML 通过异步代理读取
      api?: THostedPluginApi[] | THostedPluginApiFn;
      resources?: THostedPluginResource[];
      websocket?: THostedPluginWebSocket[] | THostedPluginWebSocketFn;
    };
  }

  export interface IPluginMeta {
    name: string;
    entry: string;
    linkWith: string[];
    handler?: IHostedPluginHandler;
    runtime?: import('../types/plugin-process.d.ts').ProcessInfo;
    // 不包含任何实际信息的唯一 ID
    safeId: string;
    // 插件 id 实际上是插件相对路径, 根目录为插件目录
    pluginId: string;
    // 占用的一级命令
    commandName?: string;
    logger: TLogger;
    // 插件入口文件
    entryFile: string;
    // 插件所在目录
    pluginDir: string;
  }
}

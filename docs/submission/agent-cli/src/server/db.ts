// 命令行版不连接数据库：用量记录和额度检查只在主项目里用。
export const prisma = new Proxy({}, { get() { throw new Error("命令行版不连接数据库"); } }) as never;

"""纸片分配核心算法(纯函数, 不涉及任何 IO, 方便单测)。

分配规则(最大余数法 / Hamilton):
1. 配额 quota_i = total * share_i / S, 先取整得「整份」floor(quota_i)
2. 剩余张数按小数余量从大到小, 每组补 1 张(「补份」)
3. 余量相同按批次约定顺序(即入参数组顺序, 靠前优先); 零份额组不参与补份

全程整数运算: 余量分数 = (total*share mod S) / S, 分母 S 相同,
只需比较分子 (total*share mod S), 不引入浮点误差。

支持递归二级(多级)再分配, 以及「确认锁定 + 仅重算未确认部分」。
"""


class ApportionError(ValueError):
    """配置或入参错误(对应 HTTP 400)。"""


class ShortfallError(ApportionError):
    """保留量超过当前可用量(对应 HTTP 422), 此时应保留原方案。"""

    def __init__(self, path, reserved, available):
        self.path = path
        self.reserved = reserved
        self.available = available
        self.gap = reserved - available
        super().__init__(
            f"节点 {path or '/'} 保留量 {reserved} 超过可用量 {available}, "
            f"缺口 {self.gap} 张"
        )


def hamilton(total, shares):
    """单层最大余数法分配。

    返回与 shares 等长的列表, 每项为 (整份 base, 补份 supplement, 余量分子 remainder)。
    """
    if not isinstance(total, int) or isinstance(total, bool) or total < 0:
        raise ApportionError("总张数必须是非负整数")
    n = len(shares)
    for s in shares:
        if not isinstance(s, int) or isinstance(s, bool) or s < 0:
            raise ApportionError("份额必须是非负整数")

    if n == 0:
        if total > 0:
            raise ApportionError("小组列表为空, 无法分配纸片")
        return []

    share_sum = sum(shares)
    if share_sum == 0:
        if total > 0:
            raise ApportionError("各组份额之和为 0, 无法分配非零总张数")
        # 总张数为 0: 零份额/空组也有明确结果 —— 整份 0、补份 0
        return [(0, 0, 0) for _ in shares]

    bases, remainders = [], []
    for share in shares:
        numerator = total * share
        bases.append(numerator // share_sum)
        remainders.append(numerator % share_sum)

    leftover = total - sum(bases)
    result = [[b, 0, r] for b, r in zip(bases, remainders)]

    if leftover > 0:
        # 仅正份额组有资格拿补份; 按余量分子降序、同余量按入参顺序(索引升序)
        candidates = [i for i in range(n) if shares[i] > 0]
        candidates.sort(key=lambda i: (-remainders[i], i))
        if leftover > len(candidates):
            # 数学上不会发生: leftover < 正份额组数, 这里兜底防呆
            raise ApportionError("待补张数多于可补小组, 分配异常")
        for i in candidates[:leftover]:
            result[i][1] = 1

    return [(b, sup, rem) for b, sup, rem in result]


def _join_path(parent_path, node_id):
    return f"{parent_path}/{node_id}" if parent_path else node_id


def _validate_groups(groups, seen_ids):
    if not isinstance(groups, list) or not groups:
        raise ApportionError("小组列表不能为空")
    for g in groups:
        if not isinstance(g, dict):
            raise ApportionError("每个小组必须是对象")
        gid = g.get("id")
        if not isinstance(gid, str) or not gid:
            raise ApportionError("小组 id 必须是非空字符串")
        if gid in seen_ids:
            raise ApportionError(f"小组 id 重复: {gid}")
        seen_ids.add(gid)
        share = g.get("share")
        if not isinstance(share, int) or isinstance(share, bool) or share < 0:
            raise ApportionError(f"小组 {gid} 的份额必须是非负整数")
        children = g.get("children")
        if children is not None:
            if not isinstance(children, list):
                raise ApportionError(f"小组 {gid} 的 children 必须是数组")
            _validate_groups(children, seen_ids)


def allocate_tree(groups, total, locked=None):
    """按小组树递归分配。

    groups: [{"id","name","share","children"?[...]}, ...] 顺序即批次约定顺序
    total:  本层可分配的总张数(子层永远等于父节点分到的张数, 不可能超发)
    locked: {node_path: 已确认锁定张数}; 锁定节点保留原数量、其子树冻结,
            未锁定节点之间用最大余数法重分剩余量。

    返回节点树, 每个未锁定节点含 base/supplement/remainder_num/amount;
    锁定节点返回 {"locked": True, ...} 占位, 由存储层用原方案子树替换。
    """
    locked = locked or {}
    _validate_groups(groups, set())
    if not isinstance(total, int) or isinstance(total, bool) or total < 0:
        raise ApportionError("总张数必须是非负整数")
    return _distribute(groups, total, "", locked)


def _distribute(groups, amount, parent_path, locked):
    paths = [_join_path(parent_path, g["id"]) for g in groups]

    locked_sum = sum(locked[p] for p in paths if p in locked)
    if locked_sum > amount:
        # 保留量比新总量还多: 报缺口, 上层据此保留原方案
        raise ShortfallError(parent_path or "/", locked_sum, amount)

    pool = amount - locked_sum
    unlocked = [(i, p) for i, p in enumerate(paths) if p not in locked]
    parts = hamilton(pool, [groups[i]["share"] for i, _ in unlocked])

    nodes, part_idx = [], 0
    for g, path in zip(groups, paths):
        if path in locked:
            # 占位节点: 金额固定, 子树由存储层用旧方案原样接回
            nodes.append({
                "id": g["id"],
                "name": g.get("name", g["id"]),
                "path": path,
                "share": g["share"],
                "amount": locked[path],
                "locked": True,
                "children": [],
            })
            continue

        base, supplement, remainder = parts[part_idx]
        part_idx += 1
        node = {
            "id": g["id"],
            "name": g.get("name", g["id"]),
            "path": path,
            "share": g["share"],
            "base": base,                 # 整份
            "supplement": supplement,     # 补份(0 或 1)
            "remainder_num": remainder,   # 余量分子(审计用: 余量 = remainder/S)
            "amount": base + supplement,
            "confirmed": False,
            "children": [],
        }
        children = g.get("children")
        if children:
            # 子层以父节点实际分到的张数为总量再分, 天然不可能超过父级
            node["children"] = _distribute(children, node["amount"], path, locked)
        nodes.append(node)
    return nodes


def walk_nodes(nodes):
    """深度优先展开节点树。"""
    for node in nodes:
        yield node
        yield from walk_nodes(node.get("children", []))


def index_nodes(nodes):
    """返回 {path: node} 索引。"""
    return {n["path"]: n for n in walk_nodes(nodes)}

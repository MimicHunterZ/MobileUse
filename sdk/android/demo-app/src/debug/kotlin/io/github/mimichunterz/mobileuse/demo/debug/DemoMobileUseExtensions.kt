package io.github.mimichunterz.mobileuse.demo.debug

import io.github.mimichunterz.mobileuse.core.NodeAdapter
import io.github.mimichunterz.mobileuse.core.NodeHandle
import io.github.mimichunterz.mobileuse.core.NodeMetadataBuilder
import io.github.mimichunterz.mobileuse.core.NodeProvider
import io.github.mimichunterz.mobileuse.core.SnapshotContext
import io.github.mimichunterz.mobileuse.demo.BadgeTag
import io.github.mimichunterz.mobileuse.demo.CustomBadgeView
import io.github.mimichunterz.mobileuse.demo.MockCanvasHostView
import io.github.mimichunterz.mobileuse.protocol.JsonString
import io.github.mimichunterz.mobileuse.protocol.NodeActionKind
import io.github.mimichunterz.mobileuse.protocol.NodeState
import io.github.mimichunterz.mobileuse.protocol.RawNode
import io.github.mimichunterz.mobileuse.protocol.Rect

/** Discovered via META-INF/services; handles CustomBadgeView and unregistered subclasses like VipBadgeView. */
class CustomBadgeViewAdapter : NodeAdapter<CustomBadgeView> {
    override val targetType: Class<CustomBadgeView> = CustomBadgeView::class.java

    override fun describe(target: CustomBadgeView, builder: NodeMetadataBuilder) {
        builder.role = "card"
        builder.text = target.badgeTitle
        builder.ext["badgeType"] = JsonString(target.javaClass.simpleName)
    }

    override fun children(target: CustomBadgeView): List<Any> = target.tags
}

/** Discovered via META-INF/services; describes virtual BadgeTag children returned by CustomBadgeViewAdapter. */
class BadgeTagAdapter : NodeAdapter<BadgeTag> {
    override val targetType: Class<BadgeTag> = BadgeTag::class.java

    override fun describe(target: BadgeTag, builder: NodeMetadataBuilder) {
        builder.role = "tag"
        builder.text = target.label
        builder.testId = target.id
    }
}

/** Discovered via META-INF/services; claims MockCanvasHostView and snapshots its virtual widget subtree. */
class MockCanvasNodeProvider : NodeProvider {
    override val id: String = "mock-canvas"
    override val priority: Int = 10

    override fun claims(host: Any): Boolean = host is MockCanvasHostView

    override fun snapshot(mount: Any, ctx: SnapshotContext): RawNode? {
        val host = mount as? MockCanvasHostView ?: return null
        val loc = IntArray(2)
        host.getLocationOnScreen(loc)
        val hostBounds = Rect(
            x = loc[0].toDouble(),
            y = loc[1].toDouble(),
            width = host.width.toDouble(),
            height = host.height.toDouble(),
        )
        val hostId = ctx.registry.idFor(host)
        val childWidth = if (host.widgets.isNotEmpty()) hostBounds.width / host.widgets.size else hostBounds.width
        val children = host.widgets.mapIndexed { index, widget ->
            RawNode(
                id = ctx.registry.idFor(widget),
                className = widget.javaClass.name,
                simpleName = "Canvas.${widget.widgetType}",
                role = widget.widgetType.lowercase(),
                text = widget.text,
                testId = widget.testTag,
                bounds = Rect(
                    x = hostBounds.x + index * childWidth,
                    y = hostBounds.y,
                    width = childWidth,
                    height = hostBounds.height,
                ),
                state = NodeState(enabled = true),
                actions = if (widget.clickable) listOf(NodeActionKind.CLICK) else emptyList(),
                origin = id,
            )
        }
        return RawNode(
            id = hostId,
            className = host.javaClass.name,
            simpleName = host.javaClass.simpleName,
            role = "canvas",
            bounds = hostBounds,
            state = NodeState(enabled = host.isEnabled),
            actions = emptyList(),
            origin = id,
            children = children.takeIf { it.isNotEmpty() },
        )
    }

    override fun resolve(localKey: String): NodeHandle? = null
}

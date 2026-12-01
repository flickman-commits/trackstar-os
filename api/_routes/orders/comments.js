/**
 * /api/orders/comments
 *
 * GET    ?orderId=xxx            — List comments for an order (newest first)
 * POST   { orderId, action: 'image', imageData, imageName } — Upload one image for a comment being written: { url }
 * POST   { orderId, text?, imageUrls? }   — Add a comment, with up to 5 images uploaded first
 * POST   { orderId, text?, imageData, imageName } — Add a comment with one image (older callers)
 * DELETE { commentId }           — Delete a comment + its image from storage
 */

import prisma from '../../_lib/prisma.js'
import { setCors, requireAdmin } from '../../_lib/auth.js'
import { loadActiveUser, recordAudit, fullName } from '../../_lib/users.js'
import { slackTo } from '../../../server/lib/slack.js'
import { sendPublicError } from '../../../server/lib/publicError.js'
import { storage } from '../../../server/lib/storage.js'

export default async function handler(req, res) {
  if (setCors(req, res, { methods: 'GET, POST, DELETE, OPTIONS' })) return
  const actor = (await requireAdmin(req, res))
  if (!actor) return

  try {
    if (req.method === 'GET') {
      const { orderId } = req.query
      if (!orderId) return res.status(400).json({ error: 'orderId is required' })

      const comments = await prisma.orderComment.findMany({
        where: { orderId },
        orderBy: { createdAt: 'desc' }
      })

      return res.status(200).json({ comments })
    }

    if (req.method === 'POST') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {})
      const { orderId, text, imageData, imageName } = body

      if (!orderId) return res.status(400).json({ error: 'orderId is required' })
      const order = await prisma.order.findUnique({ where: { id: orderId } })
      if (!order) return res.status(404).json({ error: 'Order not found' })

      // One image per request: five phone photos in one body would pass the
      // 4.5MB a request can carry, so the page uploads each, then saves the comment.
      if (body.action === 'image') {
        if (!imageData) return res.status(400).json({ error: 'imageData is required' })
        const up = await uploadCommentImage(orderId, imageData, imageName)
        if (up.error) return res.status(up.status).json({ error: up.error })
        return res.status(200).json({ url: up.url })
      }

      // Only images uploaded above for this order: never a link from anywhere else.
      const ours = storage().storage.from('order-comments').getPublicUrl(`${orderId}/`).data.publicUrl
      const given = Array.isArray(body.imageUrls) ? body.imageUrls.filter(u => typeof u === 'string') : []
      if (given.length > MAX_IMAGES) return res.status(400).json({ error: `Up to ${MAX_IMAGES} images on a comment.` })
      if (given.some(u => !u.startsWith(ours) || u.slice(ours.length).includes('/'))) return res.status(400).json({ error: 'Those images are not this order\'s uploads. Attach them again.' })
      const imageUrls = [...given]
      if (imageData) {
        const up = await uploadCommentImage(orderId, imageData, imageName)
        if (up.error) return res.status(up.status).json({ error: up.error })
        imageUrls.push(up.url)
      }
      if (!text && !imageUrls.length) return res.status(400).json({ error: 'Write something or attach an image.' })
      const imageUrl = imageUrls[0] || null

      // The session token carries no name, only id/email/role, so read the
      // author rather than stamping an email onto every comment. authorName is
      // denormalised alongside authorId so a comment still says who wrote it
      // after that person's account is deleted.
      const author = await loadActiveUser(actor)
      const comment = await prisma.orderComment.create({
        data: {
          orderId,
          text: text || null,
          imageUrl,
          imageUrls,
          authorId: author?.isSystem ? null : author?.id ?? null,
          authorName: (author && !author.isSystem ? fullName(author) : null) || actor.email || null,
        }
      })

      console.log(`[comments] Added to order ${order.orderNumber}: ${text ? 'text' : ''}${imageUrls.length ? ` +${imageUrls.length} image${imageUrls.length === 1 ? '' : 's'}` : ''}`)

      // Slack notification to Dan when a comment is added (fire and forget)
      if (text && order.trackstarOrderType === 'custom') {
        const shopifyData = order.shopifyOrderData
        const displayNum = (shopifyData && typeof shopifyData === 'object' && 'name' in shopifyData)
          ? String(shopifyData.name) : `#${order.parentOrderNumber}`
        const truncated = text.length > 200 ? text.substring(0, 200) + '...' : text
        slackTo('alerts', `💬 <@U04KBDJH5C3> New comment on order *${displayNum}*:\n> _"${truncated}"_`)
      }

      return res.status(201).json({ success: true, comment })
    }

    if (req.method === 'DELETE') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {})
      const { commentId } = body

      if (!commentId) return res.status(400).json({ error: 'commentId is required' })

      const comment = await prisma.orderComment.findUnique({ where: { id: commentId } })
      if (!comment) return res.status(404).json({ error: 'Comment not found' })

      // Anyone may delete their own comment; deleting someone else's is an
      // admin action. Tidying up after yourself should not need a promotion,
      // and editing the record of what a colleague said should not be casual.
      const me = await loadActiveUser(actor)
      if (!me) return res.status(401).json({ error: 'Your account is no longer active. Sign in again.' })
      const isOwn = comment.authorId && comment.authorId === me.id
      if (!isOwn && me.role !== 'admin') {
        return res.status(403).json({ error: 'Only an admin can delete someone else\'s comment.' })
      }

      // Clean up its images from Supabase Storage
      const paths = [...new Set([comment.imageUrl, ...(comment.imageUrls || [])].filter(Boolean))]
        .map(u => u.match(/\/storage\/v1\/object\/public\/order-comments\/(.+)$/)?.[1])
        .filter(Boolean).map(p => decodeURIComponent(p))
      if (paths.length) {
        try {
          await storage().storage.from('order-comments').remove(paths)
        } catch (e) {
          console.warn('[comments] Failed to delete image from storage:', e.message)
        }
      }

      await prisma.orderComment.delete({ where: { id: commentId } })
      console.log(`[comments] Deleted comment ${commentId}`)
      await recordAudit({
        action: 'comment.delete',
        summary: `Deleted a comment on order ${comment.orderId}${isOwn ? ' (their own)' : ` by ${comment.authorName || 'unknown'}`}`,
        detail: { commentId, orderId: comment.orderId, text: comment.text },
        actor: me,
      })
      return res.status(200).json({ success: true })
    }

    return res.status(405).json({ error: 'Method not allowed' })
  } catch (error) {
    console.error('[comments] Error:', error)
    return sendPublicError(res, error)
  }
}

const MAX_IMAGES = 5
// Raster images only: the bucket is public, and an SVG (or anything a
// browser sniffs as HTML) served from it would run script.
const COMMENT_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic' }

/** Store one comment image under the order's folder: { url } or { error, status }. */
async function uploadCommentImage(orderId, imageData, imageName) {
  const ext = String((imageName || 'image.png').split('.').pop() || 'png').toLowerCase()
  if (!COMMENT_TYPES[ext]) return { error: 'Attach a PNG, JPG, GIF, WebP or HEIC image.', status: 400 }
  const filePath = `${orderId}/${Date.now()}-${Math.random().toString(36).substring(2, 8)}.${ext}`
  const supabase = storage()
  const { error } = await supabase.storage
    .from('order-comments')
    .upload(filePath, Buffer.from(imageData, 'base64'), { contentType: COMMENT_TYPES[ext], upsert: false })
  if (error) {
    console.error('[comments] Image upload failed:', error.message)
    return { error: 'The image did not upload. Try again.', status: 500 }
  }
  return { url: supabase.storage.from('order-comments').getPublicUrl(filePath).data.publicUrl }
}

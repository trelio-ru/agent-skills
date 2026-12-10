"""Create and configure one broadcast channel in the selected personal account.

The caller supplies a durable operation UUID. The receipt is written before
any irreversible RPC and is separate from the short-lived approval. The normal
session lock serializes receipt reads, approval consumption and Telegram I/O.
"""
import base64
import json
import re
from argparse import Namespace

VERSION = 1
USERNAME_REJECTIONS = {
    "UsernameOccupiedError", "UsernameInvalidError",
    "UsernamePurchaseAvailableError", "ChannelsAdminPublicTooMuchError",
}


def add_parsers(commands, operation_id):
    create = commands.add_parser("channel-create", help="Create or finish setting up one broadcast channel")
    create.add_argument("--operation-id", type=operation_id, required=True)
    create.add_argument("--title", required=True)
    create.add_argument("--about", default="")
    create.add_argument("--avatar", metavar="LOCAL_JPEG_OR_PNG")
    create.add_argument("--visibility", choices=("private", "public"), default="private")
    create.add_argument("--username", help="Exact username for an explicitly public channel")
    create.add_argument("--invite-link", action="store_true", help="Return a link for the private channel")
    mode = create.add_mutually_exclusive_group(required=True)
    mode.add_argument("--dry-run", action="store_true")
    mode.add_argument("--confirm", action="store_true")
    create.add_argument("--approval-hash")
    status = commands.add_parser("channel-create-status", help="Read back one channel creation receipt")
    status.add_argument("--operation-id", type=operation_id, required=True)


def options(args, r, community):
    title = community.text(args.title, 128, r).strip()
    if len(args.about) > 255 or "\x00" in args.about:
        raise r.TelegramRuntimeError("A channel description must fit 255 characters.")
    username = None
    if args.visibility == "public":
        if not re.fullmatch(r"@?[A-Za-z0-9_]{1,32}", args.username or "") or args.invite_link:
            raise r.TelegramRuntimeError("A public channel needs an exact username; --invite-link is for private channels.")
        username = args.username.removeprefix("@").lower()
    elif args.username is not None:
        raise r.TelegramRuntimeError("A username requires explicit --visibility public.")
    avatar, avatar_summary = None, None
    if args.avatar:
        # Keep the same bounded byte snapshot used for media replacement. The
        # exact approval binds its checksum, and upload never reopens the path.
        avatar, avatar_summary = r.import_authoring_tools().freeze_file(Namespace(file=args.avatar, as_file=False), r)
        if avatar_summary["mediaType"] != "photo":
            raise r.TelegramRuntimeError("Choose one local JPEG or PNG for the channel avatar.")
    return {"title": title, "about": args.about, "visibility": args.visibility,
            "inviteLink": args.invite_link, "avatar": avatar_summary}, username, avatar


def own_channel(rows, channel_id):
    matching = [row for row in rows if type(row).__name__ == "Channel" and row.id == channel_id]
    if len(matching) != 1:
        raise ValueError("Missing or ambiguous broadcast channel")
    channel = matching[0]
    if not channel.broadcast or channel.megagroup or not channel.creator or channel.min:
        raise ValueError("The exact channel is not a full owned broadcast channel")
    return channel


def created_channel(response, title):
    # The creation service event proves which ID belongs to this RPC.
    # An equal title in the account's dialogs cannot establish that identity.
    events = [row.message for row in response.updates
              if type(row).__name__ == "UpdateNewChannelMessage"
              and type(getattr(row.message, "action", None)).__name__ == "MessageActionChannelCreate"]
    if len(events) != 1 or events[0].action.title != title:
        raise ValueError("Missing or ambiguous native creation event")
    channel = own_channel(response.chats, events[0].peer_id.channel_id)
    if channel.title != title:
        raise ValueError("Native creation title mismatch")
    return channel


async def fresh_channel(client, channel, f):
    result = await client(f.channels.GetFullChannelRequest(channel=channel))
    # A recovered receipt supplies a PeerChannel. The initial call can use
    # the complete Channel returned by Telegram, including its access hash.
    channel_id = getattr(channel, "channel_id", None) or channel.id
    if type(result.full_chat).__name__ != "ChannelFull" or result.full_chat.id != channel_id:
        raise ValueError("Channel full metadata does not match the created ID")
    return own_channel(result.chats, channel_id), result.full_chat


def active_usernames(channel):
    return {entry.username.lower() for entry in channel.usernames or [] if entry.active} | (
        {channel.username.lower()} if channel.username else set())


def photo_id(channel):
    return getattr(channel.photo, "photo_id", None)


def report(receipt, channel, full, operation_id, u):
    names = sorted(active_usernames(channel))
    return {"operationId": operation_id, "created": True, "channelId": u.get_peer_id(channel),
            "setupComplete": receipt["complete"], "title": channel.title,
            "visibility": "public" if names else "private", "usernames": names, "about": full.about,
            "hasAvatar": photo_id(channel) is not None, "participantCount": full.participants_count,
            "publicUrl": "https://t.me/" + names[0] if len(names) == 1 else None,
            "usernameState": receipt["usernameState"],
            **({"usernameRejected": receipt["usernameError"]} if receipt["usernameError"] else {})}


def invite_title(operation_id):
    # A reversible UUID encoding fits Telegram's 32-character invite label.
    # Match the label on the same channel and admin, never expose/store the URL
    # in the receipt, and never issue a second link on an unknown response.
    return "Setup " + base64.urlsafe_b64encode(bytes.fromhex(operation_id.replace("-", ""))).decode().rstrip("=")


async def read_invite(client, channel, account_id, operation_id, community, r, f, t):
    title = invite_title(operation_id)
    result = await client(f.messages.GetExportedChatInvitesRequest(
        peer=channel, admin_id=t.InputUserSelf(), limit=100))
    matches = [row for row in result.invites if getattr(row, "title", None) == title
               and getattr(row, "admin_id", None) == account_id and not getattr(row, "revoked", False)]
    if len(matches) != 1:
        raise ValueError("The exact invite link could not be reconciled")
    return community.invite_row(matches[0], r)["link"]


async def execute(client, args, identity, r, community, f, t, u):
    status = args.command == "channel-create-status"
    if not status:
        if (args.dry_run and args.approval_hash) or (
            args.confirm and not re.fullmatch(r"[0-9a-f]{64}", args.approval_hash or "")
        ):
            raise r.TelegramRuntimeError("Use --dry-run, then --confirm --approval-hash with the same operation.")
        if args.confirm:
            r.assert_send_allowed(identity, confirmed=True)
        spec, username, avatar = options(args, r, community)

    account = await client.get_me()
    if type(account).__name__ != "User" or type(account.id) is not int or account.id <= 0 or account.bot:
        raise r.TelegramRuntimeError("The active Telegram user account could not be verified.")

    owner = r.edit_approval_hash({"account": account.id, "company": identity.company_id,
                                  "member": identity.member_id, "connection": identity.connection_id})
    path = r.connection_root(identity) / "config" / ("channel-setup-" + args.operation_id + ".json")
    receipt = None
    if path.exists():
        r.ensure_private_file(path)
        # A corrupt receipt must close the original operation, never reset it.
        receipt = json.loads(path.read_text(encoding="utf-8"))
        if receipt["version"] != VERSION or receipt["owner"] != owner:
            raise r.TelegramRuntimeError("The channel receipt belongs to a different account context or format.")
    elif status:
        raise r.TelegramRuntimeError("No channel creation receipt exists for this operation in the selected account.")

    def save():
        r.write_private_json(path, receipt)

    def unknown(stage):
        native_id = (receipt or {}).get("channelId")
        details = {"operationId": args.operation_id, "setupStage": stage, "automaticRetryAllowed": False}
        if native_id is not None:
            details["createdChatId"] = u.get_peer_id(t.PeerChannel(native_id))
        return r.TelegramRuntimeError(
            "Telegram channel setup was not fully verified. Read the original operation status before continuing.",
            code="TELEGRAM_ACTION_OUTCOME_UNKNOWN", details=details,
        )

    if receipt is not None and receipt["channelId"] is None:
        raise unknown("create")
    if not status:
        spec_hash = r.edit_approval_hash(spec)
        username_hash = r.edit_approval_hash({"username": username}) if username else None
        if receipt is not None and (receipt["spec"] != spec_hash or (
            receipt["usernameHash"] != username_hash and receipt["usernameState"] != "rejected"
        )):
            raise r.TelegramRuntimeError("This operation already belongs to different channel settings.")
        operation = {"version": VERSION, "command": args.command, "operationId": args.operation_id,
                     "settings": spec, "username": username, "receipt": receipt}
    channel = full = None
    if receipt is not None:
        try:
            channel, full = await fresh_channel(client, t.PeerChannel(receipt["channelId"]), f)
        except Exception as error:
            raise unknown("read_channel") from error
        if status or receipt["complete"]:
            result = report(receipt, channel, full, args.operation_id, u)
            if receipt["inviteStarted"]:
                try:
                    result["inviteLink"] = await read_invite(client, channel, account.id, args.operation_id, community, r, f, t)
                except Exception:
                    result["inviteState"] = "unverified"
            return result
    if args.dry_run:
        preview = {**spec, "username": username, "actingAccount": r.public_entity(account),
                   "operationId": args.operation_id, "existingChannel": (
                       report(receipt, channel, full, args.operation_id, u) if receipt else None)}
        community.bounded_result(preview, r, 20000)
        return {"dryRun": True, "approvalHash": r.scheduled_approval(identity, account.id, operation),
                "expiresInSeconds": r.MESSAGE_APPROVAL_TTL_SECONDS, "preview": preview}

    r.scheduled_approval(identity, account.id, operation, args.approval_hash)
    stage = "create"
    try:
        if receipt is None:
            request = f.channels.CreateChannelRequest(title=spec["title"], about=spec["about"], broadcast=True)
            receipt = {"version": VERSION, "owner": owner, "spec": spec_hash, "channelId": None,
                       "photoId": None, "usernameHash": username_hash, "usernameState": None, "usernameError": None,
                       "inviteStarted": False, "complete": False}
            # A process stop anywhere from the reservation through receipt
            # commit leaves a read-only fence for this operation, across restarts.
            save()
            response = await client(request)
            new_channel = created_channel(response, spec["title"])
            receipt["channelId"] = new_channel.id
            save()
            # Retain Telethon's peer cache via its own session. The receipt
            # contains native IDs, never the channel's access hash.
            client.session.save()
            stage = "read_channel"
            channel, full = await fresh_channel(client, new_channel, f)
        else:
            stage = "read_channel"

        names = active_usernames(channel)
        expected_names = {username} if username else set()
        if channel.title != spec["title"] or full.about != spec["about"] or (names and names != expected_names):
            raise ValueError("Live channel settings no longer match the approved setup")
        if not names:
            count = full.participants_count
            if count is None:
                page = await client(f.channels.GetParticipantsRequest(
                    channel=channel, filter=t.ChannelParticipantsRecent(), offset=0, limit=1, hash=0))
                count = page.count
            if count != 1:
                raise ValueError("The private channel membership could not be verified as owner only")

        if avatar is not None:
            stage = "avatar"
            if receipt["photoId"] is None:
                if photo_id(channel) is not None:
                    raise ValueError("An existing photo would be overwritten")
                uploaded = await client.upload_file(avatar, file_name=avatar.name)
                receipt["photoId"] = 0  # An attempted write with no verified photo ID.
                save()
                updated = await client(f.channels.EditPhotoRequest(
                    channel=channel, photo=t.InputChatUploadedPhoto(file=uploaded)))
                candidate = photo_id(own_channel(updated.chats, channel.id))
                if not candidate:
                    raise ValueError("No photo ID was returned by Telegram")
                receipt["photoId"] = candidate
                save()
                channel, full = await fresh_channel(client, channel, f)
            if receipt["photoId"] == 0 or photo_id(channel) != receipt["photoId"]:
                raise ValueError("The approved photo could not be verified")

        if username is not None:
            stage = "public_username"
            if not active_usernames(channel):
                if receipt["usernameState"] in {"pending", "done"}:
                    raise ValueError("A previously attempted username cannot be verified")
                request = f.channels.UpdateUsernameRequest(channel=channel, username=username)
                receipt["usernameHash"] = username_hash
                receipt["usernameState"] = "pending"
                receipt["usernameError"] = None
                save()
                try:
                    await client(request)
                except Exception as error:
                    if type(error).__name__ not in USERNAME_REJECTIONS:
                        raise
                    # These replies explicitly reject the username RPC. Only
                    # a new preview can authorize another name on this ID.
                    receipt["usernameState"] = "rejected"
                    receipt["usernameError"] = type(error).__name__
                    save()
                    return report(receipt, channel, full, args.operation_id, u)
                channel, full = await fresh_channel(client, channel, f)
            if active_usernames(channel) != expected_names:
                raise ValueError("The approved public username could not be verified")
            receipt["usernameState"] = "done"
            receipt["usernameError"] = None
            save()

        link = None
        if spec["inviteLink"]:
            stage = "invite"
            if not receipt["inviteStarted"]:
                receipt["inviteStarted"] = True
                save()
                await client(f.messages.ExportChatInviteRequest(peer=channel, title=invite_title(args.operation_id)))
            link = await read_invite(client, channel, account.id, args.operation_id, community, r, f, t)

        receipt["complete"] = True
        save()
        return {**report(receipt, channel, full, args.operation_id, u), **({"inviteLink": link} if link else {})}
    except Exception as error:
        raise unknown(stage) from error

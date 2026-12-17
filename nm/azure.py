"""Azure response validation and provider error types."""
import json

class ReadError(ValueError):
    """Safe user feedback. Provider stderr can include account details."""


class DatasetError(ReadError):
    """A dataset can be incomplete without invalidating other authorized datasets."""


class TransientGraphError(DatasetError):
    """Retry just this page, keeping the same scope and continuation token."""


class IncompletePage(TransientGraphError):
    """A successful HTTP/CLI exit with an unreadable response body."""


def azure_response(raw, graph, transport):
    # Never put raw payloads, request bodies or account identifiers in diagnostics.
    stage = "Azure Resource Graph" if graph else "Azure resource settings"
    label = f"{stage} ({transport})"
    try:
        value = json.loads(raw)
    except (ValueError, RecursionError):
        prefix = raw[:512].removeprefix(b"\xef\xbb\xbf").lstrip().lower()
        if prefix.startswith(b"<"):
            raise ReadError(f"{label} returned a web page instead of JSON. Check the proxy or network sign-in for Azure Resource Manager.") from None
        kind = "an empty response" if not raw.strip() else "incomplete or malformed JSON"
        error = IncompletePage if graph else ReadError
        raise error(f"{label} returned {kind} ({len(raw):,} bytes). Check the network or proxy.") from None
    if not isinstance(value, dict):
        raise ReadError(f"{label} returned an unexpected JSON format. Check the Azure endpoint.")
    return value


def azure_failure(stage, message, exit_code):
    # Only return fixed diagnostics. Raw CLI output can contain account data.
    text=message.lower()
    if any(s in text for s in ("aadsts", "interaction_required","unauthorized","authenticationfailed","invalid_grant","expired","az login","401")):
        reason="Sign in again with az login --use-device-code and choose Check again."
    elif any(s in text for s in ("subscriptionnotfound","no subscriptions","doesn't exist in cloud","cannot find subscription","subscription not found")):
        reason="That subscription is unavailable. Check the tenant and select an enabled subscription."
    elif "resourcegroupnotfound" in text:
        reason="The resource group was not found. Check its name and subscription."
    elif any(s in text for s in ("authorizationfailed","forbidden","does not have authorization","403","permission denied")):
        reason="Access denied. Check the tenant, subscription and Reader access for this scope."
    elif any(s in text for s in ("invalidquery","parserfailure","badrequest","invalidapiversion","invalidrequest","invalid query")):
        reason="Azure rejected the query. Try Subscription · Resource list for basic inventory."
    elif any(s in text for s in ("unrecognized arguments","not a valid command","misspelled","invalid choice")):
        reason="The installed Azure CLI rejected the command. Check az version and update the CLI."
    elif "certificate" in text or "ssl" in text:
        reason="TLS verification failed. Check your network, proxy and trusted certificates."
    elif any(s in text for s in ("429","throttl","toomanyrequests")):
        reason="Azure rate limited this read. Wait a minute before retrying."
    elif any(s in text for s in ("connection", "timed out", "name resolution","proxyerror")):
        reason="Azure could not be reached. Check the network or proxy."
    elif stage=="Azure Resource Graph":
        reason="Try Subscription · Resource list for basic inventory, or sign in again."
    else:
        reason="Run az account show in this terminal and verify the subscription and scope."
    return f"{stage} failed (exit {exit_code}). {reason}"

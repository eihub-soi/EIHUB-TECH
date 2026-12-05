import os
import httpx
import asyncio
from typing import Optional, List

def _sanitize_email_subject(subject: str) -> str:
    return (subject or "").replace("\r", " ").replace("\n", " ").strip()


def _is_email_disabled() -> bool:
    return (
        os.environ.get("ENVIRONMENT", "").strip().lower() == "preview"
        or os.environ.get("VERCEL_ENV", "").strip().lower() == "preview"
        or os.environ.get("DISABLE_EMAIL_SENDING", "").strip().lower() == "true"
    )


async def send_brevo_email(
    to_email: str,
    subject: str,
    html_content: str,
    attachment: Optional[list] = None,
    sender_name_override: Optional[str] = None,
    reply_to_email: Optional[str] = None,
) -> bool:
    if _is_email_disabled():
        print("[Brevo Service] Email sending disabled in Preview/safe mode.")
        return False
    api_key = os.environ.get("BREVO_API_KEY")
    sender_email = os.environ.get("BREVO_SENDER_EMAIL", "eihubsoi@gmail.com")
    sender_name = sender_name_override or os.environ.get("BREVO_SENDER_NAME", "EI HUB Support")
    
    if not api_key:
        print("[Brevo Service] API key not configured. Cannot send email.")
        return False
        
    payload: dict = {
        "sender": {"name": sender_name, "email": sender_email},
        "to": [{"email": to_email}],
        "subject": _sanitize_email_subject(subject),
        "htmlContent": html_content
    }
    if reply_to_email:
        payload["replyTo"] = {"email": reply_to_email}
    
    if attachment:
        payload["attachment"] = attachment
        
    headers = {
        "accept": "application/json",
        "content-type": "application/json",
        "api-key": api_key
    }
    
    max_retries = 3
    delay = 1.0
    for attempt in range(max_retries):
        try:
            async with httpx.AsyncClient(timeout=15.0) as http_client:
                response = await http_client.post("https://api.brevo.com/v3/smtp/email", json=payload, headers=headers)
                if response.status_code in [200, 201, 202]:
                    print("[Brevo Service] Email sent successfully.")
                    return True
                else:
                    print(f"[Brevo Service] API error (Attempt {attempt + 1}): HTTP {response.status_code}")
        except Exception as e:
            print(f"[Brevo Service] Failed to send email (Attempt {attempt + 1}): {type(e).__name__}")
        
        if attempt < max_retries - 1:
            await asyncio.sleep(delay)
            delay *= 2.0

    return False

async def send_brevo_email_advanced(to_emails: List[str], subject: str, html_content: str, cc_emails: Optional[List[str]] = None, bcc_emails: Optional[List[str]] = None, attachment: Optional[list] = None) -> bool:
    if _is_email_disabled():
        print("[Brevo Service] Advanced email sending disabled in Preview/safe mode.")
        return False
    api_key = os.environ.get("BREVO_API_KEY")
    sender_email = os.environ.get("BREVO_SENDER_EMAIL", "eihubsoi@gmail.com")
    sender_name = os.environ.get("BREVO_SENDER_NAME", "EI HUB Support")
    
    if not api_key:
        print("[Brevo Service] API key not configured. Cannot send email.")
        return False
        
    payload = {
        "sender": {"name": sender_name, "email": sender_email},
        "to": [{"email": email} for email in to_emails],
        "subject": _sanitize_email_subject(subject),
        "htmlContent": html_content
    }
    
    if cc_emails:
        payload["cc"] = [{"email": email} for email in cc_emails]
    if bcc_emails:
        payload["bcc"] = [{"email": email} for email in bcc_emails]
    if attachment:
        payload["attachment"] = attachment
        
    headers = {
        "accept": "application/json",
        "content-type": "application/json",
        "api-key": api_key
    }
    
    max_retries = 3
    delay = 1.0
    for attempt in range(max_retries):
        try:
            async with httpx.AsyncClient(timeout=15.0) as http_client:
                response = await http_client.post("https://api.brevo.com/v3/smtp/email", json=payload, headers=headers)
                if response.status_code in [200, 201, 202]:
                    print("[Brevo Service] Advanced email sent successfully.")
                    return True
                else:
                    print(f"[Brevo Service] API error (Attempt {attempt + 1}): HTTP {response.status_code}")
        except Exception as e:
            print(f"[Brevo Service] Failed to send advanced email (Attempt {attempt + 1}): {type(e).__name__}")
        
        if attempt < max_retries - 1:
            await asyncio.sleep(delay)
            delay *= 2.0

    return False


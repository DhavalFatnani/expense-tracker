FROM mcr.microsoft.com/playwright/python:v1.58.0-jammy

WORKDIR /app

COPY requirements_ui.txt /app/requirements_ui.txt
RUN pip install --no-cache-dir -r /app/requirements_ui.txt

COPY . /app

ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1
ENV PLAYWRIGHT_HEADLESS=true

EXPOSE 5050

CMD ["python", "app_ui.py"]

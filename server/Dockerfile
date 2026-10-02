FROM python:3.11-alpine
WORKDIR /app
RUN pip install --no-cache-dir edge-tts==7.2.8
COPY server/app.py /app/server/app.py
COPY web /app/web
EXPOSE 5178
CMD ["python", "/app/server/app.py", "--host", "0.0.0.0", "--port", "5178"]

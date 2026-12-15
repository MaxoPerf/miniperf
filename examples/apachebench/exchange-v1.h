/* Included by the pinned ApacheBench completion hooks. Each connection owns
 * its response prefix until ab copies that request's measurements to stats. */
#define MP_BODY_LIMIT 65536
static FILE *mp_output;
static int mp_capture;

static int mp_status(const char *header)
{
    if (strncmp(header, "HTTP/1.1 ", 9) && strncmp(header, "HTTP/1.0 ", 9))
        return 0;
    if (header[9] < '2' || header[9] > '5' || !isdigit((unsigned char)header[10]) ||
        !isdigit((unsigned char)header[11]) ||
        (header[12] != ' ' && header[12] != '\r' && header[12] != '\n' && header[12] != 0))
        return 0;
    return (header[9] - '0') * 100 + (header[10] - '0') * 10 + header[11] - '0';
}

static void mp_append(struct connection *c, const char *bytes, size_t count)
{
    size_t take;
    if (!mp_capture || c->mp_status < 300 || !count) return;
    take = ap_min(count, MP_BODY_LIMIT - c->mp_used);
    if (!take) return;
    if (!c->mp_body) {
        c->mp_body = malloc(MP_BODY_LIMIT);
        if (!c->mp_body) { perror("ab exchange capture"); exit(1); }
    }
    memcpy(c->mp_body + c->mp_used, bytes, take);
    c->mp_used += take;
}

static void mp_field(const char *bytes, size_t length)
{
    char encoded[4 * ((MP_BODY_LIMIT + 2) / 3) + 1];
    apr_base64_encode_binary(encoded, (const unsigned char *)bytes, (int)length);
    fputs(encoded, mp_output);
}

static void mp_result(struct connection *c, const struct data *s)
{
    if (!mp_output) return;
    fprintf(mp_output, "MPAB1\t%d\t%" APR_TIME_T_FMT "\t%" APR_TIME_T_FMT
            "\t%" APR_TIME_T_FMT "\t%" APR_TIME_T_FMT "\t%d\t%d\t%" APR_SIZE_T_FMT,
            done, s->starttime / 1000, ap_round_ms(s->time), ap_round_ms(s->ctime),
            ap_round_ms(s->waittime), c->mp_status, c->mp_error, c->bread);
    if (mp_capture && c->mp_status >= 300) {
        fputc('\t', mp_output); mp_field(request, reqlen);
        fputc('\t', mp_output); mp_field(c->cbuff, strlen(c->cbuff));
        fputc('\t', mp_output); mp_field(c->mp_body ? c->mp_body : "", c->mp_used);
    }
    fputc('\n', mp_output);
    if (fflush(mp_output) || ferror(mp_output)) { perror("ab exchange stream"); exit(1); }
}

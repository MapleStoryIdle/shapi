import type { ButtonHTMLAttributes } from 'react'
import { useTranslation } from '@/lib/use-translation'
import { FileIcon } from '../FileIcon'
import { filename } from './navigation'

export function useLabel() {
    const { locale } = useTranslation()
    return (zh: string, en: string) => locale === 'zh-CN' ? zh : en
}

export function Tool({ title, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { title: string }) {
    return <button type="button" className="cv-tool" title={title} aria-label={title} {...rest}>{children}</button>
}

export function Glyph({ path }: { path: string }) {
    const name = filename(path)
    const ext = name.split('.').pop()?.toLowerCase()
    const kind = ext === 'java' ? (/^(I[A-Z]|.*(?:Api|Mapper)\.)/.test(name) ? 'I' : /Enum\./.test(name) ? 'E' : 'C') : null
    return kind ? <b className={'cv-glyph ' + kind}>{kind}</b> : <FileIcon fileName={name} size={16} />
}
